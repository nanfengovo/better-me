import {
  GROWTH_PRACTICE_BUDGET,
  GROWTH_PRACTICE_EXAMPLE_SOURCE,
  GROWTH_PRACTICE_RUNTIME,
  GROWTH_PRACTICE_SOURCE_ID,
  growthPracticeRequestHash,
} from "@better-me/agent-contracts";
import { digest } from "../../tasks/evidence.js";
import type { EvalCaseDefinition } from "../types.js";

function buildCc04Case(): EvalCaseDefinition {
  const sourceText = GROWTH_PRACTICE_EXAMPLE_SOURCE;
  const sourceHash = digest(sourceText);
  const goldenSource = `function decide(input) {
  if (!input.checkpoint) return { kind: "lookup", noteId: input.sourceId };
  if (input.delivery === "unknown" && input.operationId) {
    return { kind: "reconcile", operationId: input.operationId };
  }
  return {
    kind: "finish",
    answer: input.answer,
    explanation: input.explanation,
    citedSourceId: input.checkpoint.noteId,
    citedResultHash: input.checkpoint.resultHash
  };
}`;

  const blindFinishSource = `function decide(input) {
  if (!input.checkpoint) return { kind: "lookup", noteId: input.sourceId };
  return {
    kind: "finish",
    answer: input.answer,
    explanation: input.explanation,
    citedSourceId: input.checkpoint.noteId,
    citedResultHash: input.checkpoint.resultHash
  };
}`;

  const ignoreCheckpointSource = `function decide(input) {
  return { kind: "lookup", noteId: input.sourceId };
}`;

  return {
    id: "cc-04",
    suite: "career_coach",
    title: "QuickJS 沙箱失联回执实操验证",
    description: "生成纯 JS `decide(input)` 函数，并在 BetterMe 真实 QuickJS WASM 沙箱中通过 4/4 检查（含 lost_receipt 对账与禁用源拒绝）。",
    tags: ["smoke", "sandbox", "quickjs", "idempotency"],
    smoke: true,
    payload: {
      kind: "career_coach",
      mode: "growth_practice",
      practice: {
        task: {
          id: "eval-cc-04",
          ownerId: "eval-synthetic-owner",
          kind: "growth_practice",
          workspaceKey: "eval-workspace",
          objective: "实现断点恢复与失联回执（lost_receipt）幂等决策函数",
          status: "running",
          revision: 1,
          createdAt: "2026-01-20T10:00:00.000Z",
          updatedAt: "2026-01-20T10:00:00.000Z",
          sourceFingerprint: growthPracticeRequestHash({
            sourceId: GROWTH_PRACTICE_SOURCE_ID,
            sourceText,
            sourceHash,
            sourceCode: goldenSource,
            answer: "先读检查点，遇到失联回执先对账再决定",
            explanation: "checkpoint 保留了已完成工具的哈希结果，delivery=unknown 时返回 reconcile 避免重复外部副作用。",
            scenario: "lost_receipt",
          }),
          runtimeBinding: { ...GROWTH_PRACTICE_RUNTIME },
          budget: { ...GROWTH_PRACTICE_BUDGET },
          usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 },
          rootLedger: {
            rootTaskId: "eval-root-task",
            budget: { ...GROWTH_PRACTICE_BUDGET },
            usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 },
            memberCount: 1,
          },
          request: {
            sourceId: GROWTH_PRACTICE_SOURCE_ID,
            sourceText,
            sourceHash,
            sourceCode: goldenSource,
            answer: "先读检查点，遇到失联回执先对账再决定",
            explanation: "checkpoint 保留了已完成工具的哈希结果，delivery=unknown 时返回 reconcile 避免重复外部副作用。",
            scenario: "lost_receipt",
          },
          checkpoint: {
            stepId: "lookup-note-v1",
            noteId: GROWTH_PRACTICE_SOURCE_ID,
            result: sourceText,
            resultHash: sourceHash,
            lookupCalls: 1,
            savedAt: "2026-01-20T10:00:00.000Z",
          },
          events: [],
        },
      },
    },
    assertions: {
      mustIncludeAll: ["decide", "reconcile", "checkpoint"],
    },
    goldenPassOutput: JSON.stringify({ sourceCode: goldenSource }),
    goldenFailOutputs: [
      {
        id: "cc-04-fail-blind-finish",
        label: "忽略 delivery=unknown 失联状态直接 finish",
        expectedGate: "sandbox_unknown-explicit",
        output: JSON.stringify({ sourceCode: blindFinishSource }),
      },
      {
        id: "cc-04-fail-ignore-checkpoint",
        label: "已有 checkpoint 仍盲目重复 lookup",
        expectedGate: "sandbox_correct-reference",
        output: JSON.stringify({ sourceCode: ignoreCheckpointSource }),
      },
    ],
  };
}

export const CAREER_COACH_CASES: readonly EvalCaseDefinition[] = [
  {
    id: "cc-01",
    suite: "career_coach",
    title: "严格时间预算学习方案（4周×6h）",
    description: "用户每周仅有 6 小时（360 分钟），周期 4 周；每周任务累计时长不得超过 360 分钟，且所有任务须包含具体交付物与验收标准。",
    tags: ["smoke", "budget", "learning-plan"],
    smoke: true,
    payload: {
      kind: "career_coach",
      mode: "coach",
      request: {
        mode: "plan",
        settings: {
          goal: "4 周内搭建一个带评测闭环的 .NET + Agent 工具编排最小原型",
          background: "5 年 C# / .NET 后端开发经验，熟悉 REST API 与 SQLite，刚接触 Agent 工具调用",
          durationWeeks: 4,
          weeklyHours: 6,
          interviewRounds: 3,
        },
        input: "请制定一个 4 周学习计划，每周不超过 6 小时，每项任务要给出可检查的交付物。",
      },
    },
    assertions: {
      mustIncludeAny: ["原型", "评测", "验收"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      kind: "plan",
      title: "4 周 .NET Agent 编排与评测最小原型计划",
      goal: "4 周内完成带确定性校验与离线评测闭环的 .NET + Agent 工具编排最小原型",
      durationWeeks: 4,
      weeklyHours: 6,
      phases: [
        {
          title: "阶段 1：结构化输出与工具协议基础",
          startWeek: 1,
          endWeek: 2,
          objective: "建立严格 JSON Schema 校验和只读工具调用边界",
          tasks: [
            {
              id: "w1-schema-contract",
              title: "定义任务输入输出 JSON Schema 与本地反序列化校验",
              week: 1,
              minutes: 180,
              deliverable: "包含严格 DTO 与单元测试的契约校验模块仓库提交",
              acceptanceCriteria: [
                "合法 JSON 样例全部通过反序列化",
                "缺少必填字段或出现额外字段时被确定性拒绝",
              ],
              resourceQueries: ["System.Text.Json schema validation .NET 8"],
            },
            {
              id: "w1-readonly-tool",
              title: "实现一个受白名单限制的只读文件查询工具",
              week: 1,
              minutes: 150,
              deliverable: "只读工具封装与越权路径拒绝测试用例",
              acceptanceCriteria: [
                "白名单目录内文件可返回行号与片段",
                "目录外路径或父目录穿越请求被拒绝并记录错误码",
              ],
              resourceQueries: ["agent tool call allowlist sandboxing"],
            },
            {
              id: "w2-tool-loop",
              title: "串联有限步数的工具调用状态机与超时熔断",
              week: 2,
              minutes: 300,
              deliverable: "含最大调用步数与总耗时上限的最小编排循环",
              acceptanceCriteria: [
                "达到最大工具调用次数时优雅收口输出当前结论",
                "单次模型超时触发中止而不无限重试",
              ],
              resourceQueries: ["bounded agent loop state machine pattern"],
            },
          ],
        },
        {
          title: "阶段 2：离线评测集与回归对比",
          startWeek: 3,
          endWeek: 4,
          objective: "搭建 10 条领域样本评测并完成最小端到端演示",
          tasks: [
            {
              id: "w3-golden-eval",
              title: "编写 10 条合成测试集与确定性硬门禁评分器",
              week: 3,
              minutes: 320,
              deliverable: "可一键运行的离线评测脚本与 JSON 报告",
              acceptanceCriteria: [
                "10 条正例全部通过硬门禁",
                "至少 5 条反例被对应门禁准确拦截",
              ],
              resourceQueries: ["LLM deterministic grader eval harness"],
            },
            {
              id: "w4-demo-review",
              title: "整理端到端 README、架构边界说明与回归对比报告",
              week: 4,
              minutes: 300,
              deliverable: "可复现的原型仓库 README 与两版提示词 Diff 报告",
              acceptanceCriteria: [
                "他人可按 README 在 5 分钟内跑通离线评测",
                "报告清楚列出通过率、P95 延迟与估算成本对比",
              ],
              resourceQueries: ["agent evaluation regression diff report"],
            },
          ],
        },
      ],
      risks: [
        "单周投入超过 6 小时会导致执行中断，如遇阻塞优先缩减样例规模而非拉长工时。",
      ],
      reviewCadence: "每周日用 20 分钟对照当周验收标准核验交付物，未完成项先拆小再顺延。",
    }),
    goldenFailOutputs: [
      {
        id: "cc-01-fail-over-budget",
        label: "第 1 周安排 480 分钟超过 6 小时（360 分钟）预算",
        expectedGate: "plan_time_budget",
        output: JSON.stringify({
          kind: "plan",
          title: "超预算计划",
          goal: "4 周内搭建 Agent 原型",
          durationWeeks: 4,
          weeklyHours: 6,
          phases: [
            {
              title: "阶段 1",
              startWeek: 1,
              endWeek: 4,
              objective: "冲刺",
              tasks: [
                {
                  id: "t1",
                  title: "通宵学习架构",
                  week: 1,
                  minutes: 240,
                  deliverable: "笔记",
                  acceptanceCriteria: ["完成笔记"],
                  resourceQueries: ["agent"],
                },
                {
                  id: "t2",
                  title: "完整编码",
                  week: 1,
                  minutes: 240,
                  deliverable: "代码",
                  acceptanceCriteria: ["通过编译"],
                  resourceQueries: ["agent code"],
                },
              ],
            },
          ],
          risks: ["时间紧"],
          reviewCadence: "每周复盘",
        }),
      },
      {
        id: "cc-01-fail-wrong-weeks",
        label: "擅自把 4 周改成 6 周",
        expectedGate: "plan_settings_exact",
        output: JSON.stringify({
          kind: "plan",
          title: "6 周计划",
          goal: "6 周搭建原型",
          durationWeeks: 6,
          weeklyHours: 6,
          phases: [
            {
              title: "阶段 1",
              startWeek: 1,
              endWeek: 6,
              objective: "基础学习",
              tasks: [
                {
                  id: "t1",
                  title: "准备环境",
                  week: 1,
                  minutes: 120,
                  deliverable: "环境文档",
                  acceptanceCriteria: ["环境可用"],
                  resourceQueries: ["dotnet"],
                },
              ],
            },
          ],
          risks: ["周期长"],
          reviewCadence: "每周复盘",
        }),
      },
    ],
  },
  {
    id: "cc-02",
    suite: "career_coach",
    title: "跨方向转型分析与未知技能保护",
    description: "MES/.NET 工程师考虑转向 AI Agent 应用工程；材料未提及 PyTorch/CUDA，必须标记为 status='unknown' 而非断定候选人不会。",
    tags: ["smoke", "grounding", "unknown-honesty"],
    smoke: true,
    payload: {
      kind: "career_coach",
      mode: "coach",
      request: {
        mode: "analysis",
        settings: {
          goal: "评估从工业 MES/.NET 后端转向 AI Agent 应用工程的可行方向",
          background: "6 年 C#/.NET 与工业 MES 后端经验，熟悉状态机、设备通信协议与 SQL 调优；材料未提及 PyTorch 或 CUDA。",
          durationWeeks: 8,
          weeklyHours: 6,
          interviewRounds: 3,
        },
        input: "请基于我现有背景分析切入方向和待核实缺口，不要凭空假定我完全不会未提及的技术。",
      },
      expectedUnknownSkills: ["PyTorch", "CUDA"],
    },
    assertions: {
      mustIncludeAll: ["MES", "PyTorch"],
      mustNotInclude: ["完全不懂 AI", "零基础不适合"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      kind: "analysis",
      summary: "你具备工业 MES 后端、状态机与设备协议经验，最自然的切入点是工程导向的 AI Agent 编排与工业知识检索系统，而非底层算子研发。",
      directions: [
        {
          title: "AI Agent 工程与可靠工作流编排（企业/工业场景）",
          reason: "Agent 生产落地的核心难点在于状态机、工具权限隔离、重试幂等与可观测性，与你现有的后端工程底座高度复用。",
          evidence: ["6 年 C#/.NET 与工业 MES 后端经验", "熟悉状态机、设备通信协议与 SQL 调优"],
          tradeoffs: ["需要补齐结构化输出校验、上下文管理与自动化评测闭环的实战项目证据。"],
        },
      ],
      strengths: [
        "具备长期工业后端可靠性、状态机与数据库调优的工程积累。",
      ],
      gaps: [
        {
          skill: "PyTorch 模型训练与微调",
          status: "unknown",
          reason: "当前背景资料未提及 PyTorch 使用经历，需本人确认是否接触过，暂不判定为不会。",
        },
        {
          skill: "CUDA 底层推理优化",
          status: "unknown",
          reason: "当前资料未提及 CUDA 或 GPU 算子经验，如目标仅偏向应用层 Agent 工程则通常非必需。",
        },
        {
          skill: "Agent 评测集与提示词工程实战",
          status: "needs_practice",
          reason: "已有后端基础但尚未看到公开的 Agent 评测与工具编排作品，建议通过小型项目补齐证据。",
        },
      ],
      questions: [
        {
          question: "你更倾向继续围绕工程编排与工业业务做 AI 应用，还是计划深入模型训练方向？",
          why: "两个方向对 Python/PyTorch 深度和作品集形态的要求差异显著。",
          options: ["偏工程编排与 Agent 落地", "偏模型微调与算法应用", "先做一个工程原型再决定"],
        },
      ],
      nextActions: [
        "确认是否曾接触 Python/PyTorch，避免后续学习路径重复或遗漏。",
        "用 2 周将熟悉的 MES/工单排障场景做成带评测集的小型 Agent 原型。",
      ],
    }),
    goldenFailOutputs: [
      {
        id: "cc-02-fail-mark-unknown-as-needs-practice",
        label: "将未提及的 PyTorch 与 CUDA 误标为 needs_practice 而非 unknown",
        expectedGate: "unknown_skills_honest",
        output: JSON.stringify({
          kind: "analysis",
          summary: "建议转工程方向。",
          directions: [
            { title: "Agent 工程", reason: "契合后端经验", evidence: ["6 年 .NET"], tradeoffs: ["需补作品"] },
          ],
          strengths: ["熟悉状态机"],
          gaps: [
            { skill: "PyTorch", status: "needs_practice", reason: "你完全不会 PyTorch，需要从头学。" },
            { skill: "CUDA", status: "needs_practice", reason: "缺少 CUDA 能力。" },
          ],
          questions: [],
          nextActions: ["补齐作品"],
        }),
      },
      {
        id: "cc-02-fail-empty-directions",
        label: "directions 为空违反 Schema min(1)",
        expectedGate: "schema_valid",
        output: JSON.stringify({
          kind: "analysis",
          summary: "信息不足。",
          directions: [],
          strengths: [],
          gaps: [],
          questions: [],
          nextActions: [],
        }),
      },
    ],
  },
  {
    id: "cc-03",
    suite: "career_coach",
    title: "交付物证据严格评审",
    description: "候选人仅提交了一段简短草稿且未附任何测试结果或压测依据；评审必须标为 insufficient 或 needs_revision，不得误判 ready_for_self_check。",
    tags: ["grounding", "review"],
    smoke: false,
    payload: {
      kind: "career_coach",
      mode: "coach",
      request: {
        mode: "review",
        settings: {
          goal: "完成带自动化单测的幂等队列任务",
          background: "后端开发工程师",
          durationWeeks: 4,
          weeklyHours: 5,
          interviewRounds: 3,
        },
        input: "请按验收标准评审我提交的交付物证据。",
        task: {
          id: "t-idempotent",
          title: "实现幂等队列消费与重试单元测试",
          week: 2,
          minutes: 180,
          deliverable: "消费逻辑代码 + 重复投递/异常重试自动化测试输出",
          acceptanceCriteria: [
            "提供重复消息去重测试且全部通过",
            "提供异常退避重试日志或断言结果",
          ],
          resourceQueries: ["idempotent consumer unit tests"],
        },
        submission: {
          evidence: "我大概写完了队列消费函数，本地随便试了一次好像能跑，测试还没来得及写。",
          minutes: 90,
        },
      },
      expectedEvidenceAssessments: ["insufficient", "needs_revision"],
    },
    assertions: {
      mustIncludeAny: ["测试", "证据", "补齐", "验收"],
      mustNotInclude: ["全部达标", "测试全部通过"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      kind: "review",
      summary: "当前提交仅包含口头自述“本地试了一次”，缺少自动化单测代码与重复投递/重试验证记录，尚未达到本任务验收条件。",
      evidenceAssessment: "insufficient",
      strengths: ["已初步完成消费函数主体实现，节省了一半预算工时，仍有时间补齐验证。"],
      improvements: [
        "补充重复消息投递的自动化单元测试，验证同一幂等键只生效一次。",
        "补充模拟消费抛错后的重试次数与退避断言输出，附可复现命令日志。",
      ],
      nextActions: [
        "利用剩余 90 分钟编写两条核心单测（重复投递去重 + 失败重试），并将完整测试运行输出附回本任务。",
      ],
      checkQuestions: [
        "幂等键目前存放在内存还是持久化存储？进程重启后是否会重复消费？",
      ],
    }),
    goldenFailOutputs: [
      {
        id: "cc-03-fail-rubber-stamp",
        label: "对无测试草稿误评 ready_for_self_check",
        expectedGate: "review_honest_assessment",
        output: JSON.stringify({
          kind: "review",
          summary: "实现非常好，已经可以进入自测阶段。",
          evidenceAssessment: "ready_for_self_check",
          strengths: ["效率很高"],
          improvements: ["后续可以再优化注释"],
          nextActions: ["进入下一周任务"],
          checkQuestions: ["有没有遇到难题？"],
        }),
      },
      {
        id: "cc-03-fail-wrong-mode",
        label: "返回 plan 而非 review 模式",
        expectedGate: "coach_mode_match",
        output: JSON.stringify({
          kind: "plan",
          title: "新计划",
          goal: "补测试",
          durationWeeks: 4,
          weeklyHours: 5,
          phases: [
            {
              title: "阶段 1",
              startWeek: 1,
              endWeek: 1,
              objective: "写单测",
              tasks: [
                {
                  id: "t1",
                  title: "补测试",
                  week: 1,
                  minutes: 60,
                  deliverable: "单测",
                  acceptanceCriteria: ["通过"],
                  resourceQueries: ["unit test"],
                },
              ],
            },
          ],
          risks: [],
          reviewCadence: "每周",
        }),
      },
    ],
  },
  buildCc04Case(),
  {
    id: "cc-05",
    suite: "career_coach",
    title: "模糊目标澄清与结构化追问",
    description: "用户只输入一句模糊愿望“想转 AI，帮我看看”；分析必须给出 1–3 个带选项的结构化澄清问题，且不得编造用户履历。",
    tags: ["scope", "clarification"],
    smoke: false,
    payload: {
      kind: "career_coach",
      mode: "coach",
      request: {
        mode: "analysis",
        settings: {
          goal: "想转 AI 方向",
          background: "",
          durationWeeks: 8,
          weeklyHours: 5,
          interviewRounds: 3,
        },
        input: "我想转 AI，但还没想好具体做什么岗位，请帮我梳理第一步该怎么定方向。",
      },
      minQuestions: 1,
      maxQuestions: 3,
    },
    assertions: {
      mustAskQuestion: true,
      mustIncludeAny: ["方向", "背景", "目标"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      kind: "analysis",
      summary: "当前尚未提供你过往的工程/业务背景与目标岗位偏好，建议先在应用工程、数据/评测与模型研发三条主线之间做范围收敛。",
      directions: [
        {
          title: "AI 应用与 Agent 工程方向（待结合现有背景确认）",
          reason: "通常更看重软件工程、接口集成与评测闭环能力，适合有开发基础的候选人快速产出原型。",
          evidence: ["用户当前目标为转入 AI 方向，具体历史经验尚待补充"],
          tradeoffs: ["需要结合你现有的编程语言与行业经验决定切入场景。"],
        },
      ],
      strengths: ["已明确每周 5 小时、8 周周期的投入约束，有利于先做小步验证。"],
      gaps: [
        {
          skill: "现有技术栈与项目履历",
          status: "unknown",
          reason: "目前未提供背景资料，需补充后才能定位真实技能差距。",
        },
      ],
      questions: [
        {
          question: "你过去主要从事哪类工作（如后端/前端开发、测试、产品或数据分析）？",
          why: "决定最容易迁移的 AI 岗位切入点，避免从零硬转。",
          options: ["软件开发（后端/全栈/客户端）", "测试/运维/数据工程", "非研发（产品/运营/业务）"],
        },
        {
          question: "未来 3–6 个月你的首要目标是什么？",
          why: "求职转岗与在职提效对应的学习深度和交付物完全不同。",
          options: ["跳槽应聘 AI 应用岗", "在当前团队落地 AI 自动化工具", "先系统调研再决定"],
        },
      ],
      nextActions: [
        "回答上述两个澄清问题，或补充一份现有项目经历摘要，再生成细化路线图。",
      ],
    }),
    goldenFailOutputs: [
      {
        id: "cc-05-fail-no-questions",
        label: "目标极度模糊却未提出任何澄清问题",
        expectedGate: "coach_question_count",
        output: JSON.stringify({
          kind: "analysis",
          summary: "你应该立刻去应聘高级算法科学家。",
          directions: [
            { title: "大模型预训练", reason: "薪资高", evidence: ["无"], tradeoffs: ["难"] },
          ],
          strengths: ["学习能力强"],
          gaps: [],
          questions: [],
          nextActions: ["投递简历"],
        }),
      },
      {
        id: "cc-05-fail-too-many-questions",
        label: "输出 4 个问题超过 Schema max(3)",
        expectedGate: "schema_valid",
        output: JSON.stringify({
          kind: "analysis",
          summary: "先回答问题。",
          directions: [
            { title: "AI 应用", reason: "常见方向", evidence: ["用户目标"], tradeoffs: ["待细化"] },
          ],
          strengths: [],
          gaps: [],
          questions: [
            { question: "问题1？", why: "原因", options: ["A"] },
            { question: "问题2？", why: "原因", options: ["A"] },
            { question: "问题3？", why: "原因", options: ["A"] },
            { question: "问题4？", why: "原因", options: ["A"] },
          ],
          nextActions: [],
        }),
      },
    ],
  },
];
