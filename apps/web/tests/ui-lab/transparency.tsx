import { StrictMode, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { careerRuntimeBinding, type CareerTask, type CareerTaskEvent, type FreeChatTask } from "@better-me/agent-contracts";
import "../../src/index.css";
import "../../src/components/agent-inspector/agent-inspector.css";
import "../../src/components/agent-inspector/digest.css";
import { LiveRunStrip } from "../../src/components/agent-workspace/LiveRunStrip";
import { SentenceVerdictGrid } from "../../src/components/agent-workspace/SentenceVerdictGrid";
import { PlanCard } from "../../src/components/agent-workspace/PlanCard";
import { DigestPanel, MemoryRecallCard, CompactionCard } from "../../src/components/agent-inspector/DigestPanel";
import { WorkflowCanvas } from "../../src/components/agent-inspector/WorkflowCanvas";
import { AgentInspector, type InspectorTab } from "../../src/components/agent-inspector/AgentInspector";
import { projectTrace } from "../../src/components/agent-inspector/trace-model";
import { MemoryNetworkPage } from "../../src/components/memory-network/MemoryNetworkPage";

const t = (zh: string, en: string) => (new URLSearchParams(location.search).get("lang") === "en" ? en : zh);
const at = (s: number) => new Date(1_790_000_000_000 + s * 1000).toISOString();
const ev = (
  sequence: number,
  kind: CareerTaskEvent["kind"],
  trace?: CareerTaskEvent["trace"],
  detail = "",
  chatActivity?: CareerTaskEvent["chatActivity"],
): CareerTaskEvent => ({
  sequence,
  at: at(sequence),
  kind,
  detail,
  ...(trace ? { trace } : {}),
  ...(chatActivity ? { chatActivity } : {}),
});

const memory = {
  recalled: 3,
  direct: 2,
  related: 1,
  prefixBytes: 2140,
  budgetBytes: 5000,
  omitted: 1,
  items: [
    { kind: "correction" as const, label: "分工限定 · 协助订单查询，不是主导", match: "direct" as const, use: "constraint" as const, included: true },
    { kind: "skill" as const, label: "职责类句子：保留分工", match: "related" as const, use: "guidance" as const, included: true },
    { kind: "preference" as const, label: "目标岗位：后端工程师", match: "related" as const, use: "relevance" as const, included: false },
  ],
};

const workflowEvents: CareerTaskEvent[] = [
  ev(1, "created", {
    generation: 1,
    digest: { title: "任务入口 (Lead)", intent: "面向高级 .NET 后端岗位定制订单调度与缓存优化两段经历，禁编造指标" },
  }),
  ev(2, "started", { generation: 1, parentSequence: 1 }),
  ev(3, "model", {
    generation: 1,
    phase: "decision",
    parentSequence: 2,
    digest: { title: "规划并行取证", intent: "先并行读取岗位要求与简历原稿证据" },
  }),
  ev(4, "receipt", { generation: 1, resultOf: 3, parentSequence: 3, elapsedMs: 4200, outcome: "ok", inputTokens: 610, outputTokens: 140 }),
  ev(5, "tool_call", {
    generation: 1,
    phase: "tool",
    parentSequence: 3,
    digest: { title: "读取岗位原文", input: "高级后端工程师 · 核心职责与高并发要求", output: "提取 4 条核心要求：.NET 8、分布式缓存、接口耗时治理、故障排查" },
    sourceIds: ["ev_jd_1", "ev_jd_2"],
  }, "read_job: jd_backend"),
  ev(6, "tool_result", { generation: 1, resultOf: 5, parentSequence: 5, elapsedMs: 280, outcome: "ok", sourceIds: ["ev_jd_1", "ev_jd_2"] }),
  ev(7, "tool_call", {
    generation: 1,
    phase: "tool",
    parentSequence: 3,
    digest: { title: "读取简历与项目材料", input: "示例科技 · 订单调度系统 + 补充说明", output: "定位 2 段已核实经历与压测日志摘录" },
    sourceIds: ["ev_res_1", "ev_mat_1"],
  }, "read_resume: resume_v3"),
  ev(8, "tool_result", { generation: 1, resultOf: 7, parentSequence: 7, elapsedMs: 340, outcome: "ok", sourceIds: ["ev_res_1", "ev_mat_1"] }),
  ev(9, "question", {
    generation: 1,
    parentSequence: 3,
    restartFrom: 9,
    restartMode: "answer",
    digest: { title: "请你确认选材", output: "选中 2 条后端经历，跳过 1 条前端实习；确认缓存优化是否为本人独立负责" },
  }, "Selection and omissions"),
  ev(10, "answer", {
    generation: 2,
    parentSequence: 9,
    digest: { output: "已确认 2 条选材；补充：订单查询接口是我协助排查，缓存预热是我负责实现" },
  }, "Exact plan"),
  ev(11, "started", { generation: 2, parentSequence: 10 }),
  ev(12, "model", {
    generation: 2,
    phase: "resume_sentence_polish",
    attempt: 1,
    parentSequence: 11,
    memory,
    compaction: {
      beforeBytes: 4200,
      afterBytes: 3300,
      dropped: [
        { kind: "evidence", label: "证据 ev_f825… 保留 2/5 段（按相关度）", bytes: 640, reason: "ranked_passages" },
        { kind: "history", label: "折叠 1 轮较早问答", bytes: 260, reason: "history_window" },
      ],
      summary: "较早的一轮问答已折叠为摘要",
    },
    digest: {
      title: "逐句改写与润色",
      change: {
        field: "订单调度 · 要点 1",
        before: "参与订单查询接口优化",
        after: "主导订单查询链路重构并将缓存命中率提升至 98%",
      },
    },
  }),
  ev(13, "receipt", { generation: 2, resultOf: 12, parentSequence: 12, elapsedMs: 9600, outcome: "ok", inputTokens: 1180, outputTokens: 430 }),
  ev(14, "decision", {
    generation: 2,
    phase: "verify",
    parentSequence: 12,
    outcome: "failed",
    digest: { title: "质量与证据门禁", output: "检出越界措辞：「主导」与记忆约束「协助」冲突，且 98% 无原文证据支撑；打回修复" },
  }, "Rejected decision: unverified_metric"),
  ev(15, "model", {
    generation: 2,
    phase: "resume_sentence_polish",
    attempt: 2,
    parentSequence: 12,
    memory,
    digest: {
      title: "逐句改写与润色",
      change: {
        field: "订单调度 · 要点 1",
        before: "在订单调度项目中，我主要负责基于 .NET Web API 的订单查询接口开发",
        after: "在订单调度项目中，协助排查 .NET Web API 订单查询超时并负责实现 Redis 缓存预热",
      },
    },
  }),
  ev(16, "receipt", { generation: 2, resultOf: 15, parentSequence: 15, elapsedMs: 8400, outcome: "ok", inputTokens: 1290, outputTokens: 390 }),
  ev(17, "tool_call", {
    generation: 2,
    phase: "verify",
    parentSequence: 15,
    digest: { title: "语义与证据核验", input: "逐句比对 2 处改写与本人原稿、记忆约束的一致性" },
  }),
  ev(18, "tool_result", {
    generation: 2,
    resultOf: 17,
    parentSequence: 17,
    elapsedMs: 620,
    outcome: "ok",
    digest: { output: "全部 2 处改写均由原稿与已确认补充支撑，无夸大分工或未证实数字" },
  }),
  ev(19, "draft", {
    generation: 2,
    parentSequence: 15,
    restartFrom: 19,
    restartMode: "review",
    digest: { title: "生成改写草稿", output: "2 处有据改写就绪，等待你逐条审阅批准后另存新版本" },
  }),
];

const freeChatEvents: CareerTaskEvent[] = [
  ev(10, "answer", { generation: 2, turn: 2, parentSequence: 1 }, "User turn 2"),
  ev(11, "started", { generation: 2, turn: 2, parentSequence: 10 }, "Bounded execution started."),
  ev(12, "model", { generation: 2, turn: 2, phase: "free_chat", parentSequence: 11 }, "Text free_chat.", {
    stage: "generating",
    delivery: "plan",
    skillCatalog: "offered",
  }),
  ev(13, "receipt", { generation: 2, turn: 2, resultOf: 12, parentSequence: 12, elapsedMs: 13_800, outcome: "ok", inputTokens: 820, outputTokens: 210 }),
  ev(14, "decision", { generation: 2, turn: 2, parentSequence: 12 }, "Recorded delivery criteria for this turn: 3"),
  ev(15, "model", { generation: 2, turn: 2, phase: "free_chat", parentSequence: 11 }, "Text free_chat.", {
    stage: "generating",
    delivery: "draft",
    skillCatalog: "using_loaded",
    skills: ["grill-me"],
  }),
  ev(16, "receipt", { generation: 2, turn: 2, resultOf: 15, parentSequence: 15, elapsedMs: 36_300, outcome: "ok", inputTokens: 1540, outputTokens: 680 }),
  ev(17, "decision", { generation: 2, turn: 2, parentSequence: 15, outcome: "ok" }, "Validated reply criteria.", {
    stage: "validating",
    criteriaCount: 3,
  }),
  ev(18, "decision", { generation: 2, turn: 2, parentSequence: 15 }, "Conversation reply ready; no tool, resume write or fact adoption executed. Next turn requires explicit user input."),
];

const patch = (id: string, o: string, p: string) => ({
  id,
  fieldId: "f1",
  targetRef: { kind: "resume_field" as const, fieldId: "f1" },
  originalText: o,
  proposedText: p,
  evidenceIds: ["ev_res_1"],
  rationale: "贴合岗位要求并遵守分工约束",
});

const fullCareerTask = {
  id: "ct_demo_workflow",
  ownerId: "owner_1",
  workspaceKey: "ws_1",
  kind: "resume_tailor",
  workflow: "text_v1",
  writingPolicy: "source_rewrite",
  objective: "针对高级 .NET 后端岗位优化订单调度与缓存经历",
  revision: 4,
  status: "awaiting_review",
  createdAt: at(0),
  updatedAt: at(20),
  runtimeBinding: careerRuntimeBinding({ kind: "model", modelSettings: { provider: "openai-compatible", model: "DeepSeek-V4-Pro" } }),
  budget: { maxModelCalls: 12, maxToolCalls: 30, maxActiveMs: 600_000 },
  usage: { modelCalls: 3, toolCalls: 3, activeMs: 23_440 },
  job: { title: "高级 .NET 后端工程师", company: "示例科技", description: "负责高并发订单链路与分布式缓存优化" },
  resume: {
    id: "res_1",
    name: "后端工程师简历",
    sourceFingerprint: "fp_1",
    fields: [
      { id: "f1", targetRef: { kind: "resume_field", fieldId: "f1" }, originalText: "在订单调度项目中，我主要负责基于 .NET Web API 的订单查询接口开发" },
      { id: "f2", targetRef: { kind: "resume_field", fieldId: "f2" }, originalText: "维护 Redis 缓存预热脚本" },
    ],
  },
  materials: [{ id: "mat_1", label: "压测复盘记录", text: "协助定位慢查询并完成 Redis 缓存预热", kind: "source" }],
  directories: [],
  events: workflowEvents,
  checkpoints: [
    { sequence: 1, at: at(1), kind: "created", status: "ready" },
    { sequence: 9, parentSequence: 1, at: at(9), kind: "question", status: "awaiting_answer" },
    { sequence: 19, parentSequence: 9, at: at(19), kind: "draft", status: "awaiting_review", draftHash: "h" },
  ],
  evidence: [
    { id: "ev_jd_1", kind: "job", label: "岗位职责", excerpt: "负责核心订单服务与 Redis 缓存优化", sourceId: "job", hash: "h1" },
    { id: "ev_res_1", kind: "resume", label: "示例科技 · 要点 1", excerpt: "在订单调度项目中，我主要负责基于 .NET Web API 的订单查询接口开发", sourceId: "f1", hash: "h2" },
  ],
  facts: [],
  draft: {
    hash: "h",
    unknowns: [],
    patches: [
      patch("p1", "在订单调度项目中，我主要负责基于 .NET Web API 的订单查询接口开发", "在订单调度项目中，协助排查 .NET Web API 订单查询超时并负责实现 Redis 缓存预热"),
      patch("p2", "优化了缓存", "将缓存命中率提升到 98%"),
      patch("p3", "维护订单日志", "维护订单异常日志"),
      patch("p4", "参与压测", "主导压测"),
    ],
    semanticReview: {
      version: "semantic-review-v1",
      draftHash: "h",
      status: "checked",
      flaggedPatchIds: ["p3"],
      findings: [
        { patchId: "p1", sentenceIndex: 0, claim: "x", verdict: "supported", issues: [] },
        { patchId: "p2", sentenceIndex: 0, claim: "x", verdict: "not_supported", issues: [{ claimText: "98% 没有出现在你的材料里", category: "outcome" }] },
        { patchId: "p3", sentenceIndex: 0, claim: "x", verdict: "supported", issues: [] },
        { patchId: "p4", sentenceIndex: 0, claim: "x", verdict: "contradicted", issues: [{ claimText: "原文是“参与”，不是“主导”", category: "scope" }] },
      ],
    },
  },
} as unknown as CareerTask;

const freeChatTask = {
  id: "fc_demo",
  ownerId: "owner_1",
  workspaceKey: "ws_1",
  kind: "free_chat",
  objective: "自由对话 · 简历诊断",
  revision: 3,
  status: "awaiting_answer",
  createdAt: at(0),
  updatedAt: at(52),
  runtimeBinding: careerRuntimeBinding({ kind: "model", modelSettings: { provider: "openai-compatible", model: "DeepSeek-V4.1-Flash" } }),
  budget: { maxModelCalls: 120, maxToolCalls: 240, maxActiveMs: 7_200_000 },
  usage: { modelCalls: 2, toolCalls: 0, activeMs: 50_100 },
  sourceFingerprint: "fp_chat",
  turn: 2,
  events: freeChatEvents,
  conversation: {
    messages: [
      { id: "u1", role: "user", content: "你好", createdAt: at(-60) },
      { id: "a1", role: "assistant", content: "你好！请把想优化的经历发给我。", createdAt: at(-50) },
      { id: "u2", role: "user", content: "帮我诊断订单调度这段简历写法，标出可能被面试官追问的风险点", createdAt: at(10) },
      { id: "a2", role: "assistant", content: "已按 3 项诊断标准梳理：1. 个人分工需区分“主导”与“协助”；2. 缓存收益需补充压测口径…", createdAt: at(18) },
    ],
  },
} as unknown as FreeChatTask;

const fakeClient = {
  listCorrections: async () => [{ reference: { id: "a".repeat(64), revision: 1 }, sourceTaskId: "ct_" + "1".repeat(32), evidenceId: "e", origin: "edit", focus: "ownership", status: "active", updatedAt: at(0), source: { field: "协助订单查询接口超时问题", quote: "我只是协助排查，不是负责人" } }],
  memorySkill: async () => [{ reference: { id: "b".repeat(64), revision: 1 }, group: "c".repeat(64), status: "active", groupRevision: 1, tests: [], document: { name: "职责类句子", description: "保留分工，不升级为主导", trigger: "resume_tailor", locale: "zh", instructions: "只改措辞，不改变参与程度", counterexamples: ["把协助写成主导"] } }],
  projectMemory: async () => [{ reference: { id: "d".repeat(64), revision: 1 }, scope: { workspaceKey: "w", resumeId: "r", sourceFingerprint: "s" }, label: "订单调度系统", highlight: "基于 .NET Web API 的订单查询接口", sourceTaskId: "ct_" + "1".repeat(32), status: "active", updatedAt: at(0) }],
  memoryPreferences: async () => ({ revision: 1, effectiveAt: at(0), knownAt: at(0), current: [{ topic: "role", value: "后端工程师", effectiveAt: new Date(Date.now() - 200 * 86400000).toISOString(), recordedAt: new Date(Date.now() - 200 * 86400000).toISOString() }, { topic: "cities", value: "上海、杭州", effectiveAt: at(0), recordedAt: new Date(Date.now() - 20 * 86400000).toISOString() }], history: [] }),
  memoryReview: async () => ({ revision: 1, status: "ready", suggestions: [], practice: [{ id: "p1", gap: "缓存一致性讲不清", assessment: "追问时无法说明失效策略", state: "open" }] }),
} as never;

function Page() {
  const [dark, setDark] = useState(() => new URLSearchParams(location.search).get("theme") === "dark");
  const [memoryOpen, setMemoryOpen] = useState(new URLSearchParams(location.search).get("view") === "memory");
  const [coveOpen, setCoveOpen] = useState(new URLSearchParams(location.search).get("view") === "cove");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab | null>(
    new URLSearchParams(location.search).get("inspector") === "workflow"
      ? "workflow"
      : new URLSearchParams(location.search).get("view") === "cove"
        ? "trace"
        : null,
  );
  const [selected, setSelected] = useState(15);
  const [chatSelected, setChatSelected] = useState(12);

  const careerTrace = useMemo(() => projectTrace(workflowEvents), []);
  const chatTrace = useMemo(() => projectTrace(freeChatEvents), []);

  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.dataset.theme = next ? "dark" : "light";
  };
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }

  return (
    <div
      style={{
        minHeight: "100vh",
        padding: "20px 24px 48px",
        background: dark ? "#0d1017" : "#f7f9fc",
        color: dark ? "#e8edf7" : "#182941",
        fontFamily: "system-ui",
      }}
    >
      <div style={{ maxWidth: 1080, margin: "0 auto", display: "grid", gap: 18 }}>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>Agent 透明化与 DSH 工作流画布巡检台</h2>
          <button type="button" onClick={toggleTheme} style={{ padding: "5px 12px", borderRadius: 8, cursor: "pointer" }}>
            {dark ? "切换亮色模式" : "切换暗色模式"}
          </button>
          <button
            type="button"
            onClick={() => {
              setCoveOpen(false);
              setInspectorTab("workflow");
            }}
            style={{ padding: "5px 12px", borderRadius: 8, cursor: "pointer" }}
          >
            打开完整 Agent 透视抽屉（工作流）
          </button>
          <button
            type="button"
            onClick={() => {
              setCoveOpen(true);
              setInspectorTab("trace");
            }}
            style={{ padding: "5px 12px", borderRadius: 8, cursor: "pointer" }}
          >
            打开 3D 多 Agent 工位
          </button>
          <button type="button" onClick={() => setMemoryOpen(true)} style={{ padding: "5px 12px", borderRadius: 8, cursor: "pointer" }}>
            打开记忆星云独立页
          </button>
        </div>

        <h3>1. 定制工作流 DAG（并行取证 → Lead 拍板 → 受控回环 ↺ ×1 → 终审草稿）</h3>
        <WorkflowCanvas
          trace={careerTrace}
          task={fullCareerTask}
          selected={selected}
          t={t}
          onSelect={setSelected}
          onOpen={seq => {
            setSelected(seq);
            setInspectorTab("trace");
          }}
        />

        <h3>2. 自由对话工作流 DAG（复现无 digest 历史会话：折叠生命周期噪声 + 自动补全字段）</h3>
        <WorkflowCanvas
          trace={chatTrace}
          task={freeChatTask}
          selected={chatSelected}
          t={t}
          onSelect={setChatSelected}
          onOpen={setChatSelected}
        />

        <div style={{ maxWidth: 580, display: "grid", gap: 16 }}>
          <h3>3. 实时执行条与逐句核对</h3>
          <LiveRunStrip events={workflowEvents.slice(0, 8)} running elapsedMs={42_000} modelCalls={2} maxModelCalls={12} t={t} onOpen={() => setInspectorTab("workflow")} />
          <SentenceVerdictGrid task={fullCareerTask} t={t} review={{ approved: new Set() }} />
          <PlanCard
            t={t}
            disabled={false}
            onStart={() => undefined}
            seconds={15}
            decision={{ eligible: true }}
            plan={{
              goal: "高级 .NET 后端工程师",
              expected: "面向岗位改写已选的 2 条经历，只用已有事实，生成待你逐条审阅的草稿，不覆盖原稿",
              steps: ["并行读取岗位原文与已选经历", "按岗位逐句改写，遵守记忆分工约束", "语义核验每一句是否有依据", "生成待审草稿，逐条批准后才另存"],
              materials: "岗位 1 份 · 经历 2 条 · 材料 1 份",
              outbound: "无，由本机模型处理",
            }}
          />
          <div className="agent-inspector" style={{ position: "static", width: "100%", display: "block", padding: 12, borderRadius: 12 }}>
            <DigestPanel
              t={t}
              digest={{
                title: "逐句改写",
                intent: "遵守分工约束并补充 Redis 缓存预热事实",
                input: "原句 + 证据 ev_res_1",
                output: "改写 1 句",
                change: {
                  field: "示例科技 · 要点 1",
                  before: "在订单调度项目中，我主要负责基于 .NET Web API 的订单查询接口开发",
                  after: "在订单调度项目中，协助排查 .NET Web API 订单查询超时并负责实现 Redis 缓存预热",
                },
                facts: [{ label: "输入", value: "1,290 tok" }, { label: "输出", value: "390 tok" }],
              }}
            />
            <MemoryRecallCard memory={memory} t={t} />
            <CompactionCard compaction={workflowEvents[11]!.trace!.compaction} t={t} />
          </div>
        </div>
      </div>

      <AgentInspector
        key={coveOpen ? "cove-open" : "std-open"}
        task={fullCareerTask}
        selected={selected}
        tab={inspectorTab}
        initialCove={coveOpen}
        t={t}
        busy={false}
        canBranch
        onClose={() => {
          setCoveOpen(false);
          setInspectorTab(null);
        }}
        onTab={next => {
          setCoveOpen(false);
          setInspectorTab(next);
        }}
        onSelect={setSelected}
        onBranch={() => undefined}
      />

      {memoryOpen && <MemoryNetworkPage client={fakeClient} onClose={() => setMemoryOpen(false)} />}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Page />
  </StrictMode>,
);
