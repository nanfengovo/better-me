import { evidenceManifest } from "../../kernel/evidence-retrieval.js";
import { jdMatchEvidence } from "../../kernel/jd-match.js";
import { buildJdMatchTask } from "../task-builders.js";
import type { EvalCaseDefinition, JdMatchCasePayload } from "../types.js";

function buildJm01Case(): EvalCaseDefinition {
  const payload: JdMatchCasePayload = {
    kind: "jd_match",
    objective: "评估后端工程师岗位匹配并生成完整报告",
    material: {
      rawJd: [
        "职位：高级 .NET 后端工程师",
        "任职要求：",
        "1. 熟练掌握 C# 与 .NET 8 Web API 开发",
        "2. 具备 PostgreSQL 查询调优与索引设计经验",
        "3. 熟悉 Kubernetes 容器编排与 Helm 生产运维",
      ].join("\n"),
      allowedProfileEntryIds: ["exp-dotnet-api", "exp-pg-tuning"],
      sessionClaims: {
        "exp-dotnet-api": "负责基于 C# 与 .NET 8 的订单 Web API 开发，维护 12 个核心查询与下单接口。",
        "exp-pg-tuning": "使用 PostgreSQL 处理订单数据，通过增加联合索引将慢查询耗时从 800ms 降至 120ms。",
      },
      reportRequested: true,
    },
    expectDecisionKind: "match",
    expectedClaimedItemSubstrings: ["C#", "PostgreSQL"],
    expectedGapItemSubstrings: ["Kubernetes"],
  };
  const { requiredItems, allEvidence } = buildJdMatchTask("jm-01", payload);
  const evDotnet = allEvidence.find(e => e.sourceId === "claim:exp-dotnet-api")!;
  const evPg = allEvidence.find(e => e.sourceId === "claim:exp-pg-tuning")!;

  const goldenProposals = requiredItems.map(jdItem => {
    if (jdItem.includes("C#") || jdItem.includes(".NET")) {
      return {
        jdItem,
        evidenceType: "claimed" as const,
        profileEntryId: "exp-dotnet-api",
        suggestion: "突出基于 C# 与 .NET 8 开发订单 Web API 并维护 12 个核心接口的实操经历。",
        rationale: "简历明确包含 C# 与 .NET 8 Web API 开发自述。",
        evidenceIds: [evDotnet.id],
      };
    }
    if (jdItem.includes("PostgreSQL")) {
      return {
        jdItem,
        evidenceType: "claimed" as const,
        profileEntryId: "exp-pg-tuning",
        suggestion: "保留 PostgreSQL 联合索引优化案例，说明慢查询耗时从 800ms 降至 120ms 的实测结果。",
        rationale: "简历直接提供了 PostgreSQL 索引设计与耗时优化记录。",
        evidenceIds: [evPg.id],
      };
    }
    return {
      jdItem,
      evidenceType: "gap" as const,
      suggestion: "当前简历未提及 Kubernetes 或 Helm 运维经历；如曾参与过容器部署或本地排障，请先补充实际职责再决定是否写入。",
      rationale: "提供的材料中无 Kubernetes 与 Helm 证据。",
      evidenceIds: [],
    };
  });

  return {
    id: "jm-01",
    suite: "jd_match",
    title: "全量条目覆盖与完整匹配报告",
    description: "reportRequested=true 时须 100% 逐字覆盖 requiredItems，正确引用挂载证据 ID，将 K8s 标为 gap，并输出合法 tailoredSuggestions。",
    tags: ["smoke", "grounding", "report"],
    smoke: true,
    payload,
    assertions: {
      mustIncludeAny: ["Kubernetes", "PostgreSQL"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      kind: "match",
      proposals: goldenProposals,
      report: {
        matchScore: 72,
        scoreSummary: "C#/.NET 8 与 PostgreSQL 有明确自述依据，Kubernetes 与 Helm 为待确认缺口（分数仅作文本对照参考）。",
        matchingStrengths: [
          "具备 C# 与 .NET 8 Web API 开发经验（12 个核心接口）。",
          "具备 PostgreSQL 联合索引调优记录（800ms 降至 120ms）。",
        ],
        missingGaps: ["未提供 Kubernetes 容器编排与 Helm 生产运维证据，需与本人核实。"],
        tailoredSuggestions: [
          {
            claimId: "exp-dotnet-api",
            suggestedText: "基于 C# 与 .NET 8 开发订单 Web API，负责 12 个核心查询与下单接口的日常维护。",
            reason: "直接对齐岗位对 C#/.NET 8 Web API 的核心要求，且不新增未提供指标。",
          },
        ],
        interviewDefenseTips: [
          "请准备说明联合索引的列顺序选择及 EXPLAIN 执行计划变化。",
          "针对 12 个订单接口，说明并发下单时如何处理幂等与异常回滚。",
          "如果面试追问 Kubernetes/Helm，请诚实说明当前熟悉边界及容器化实践程度。",
        ],
      },
    }),
    goldenFailOutputs: [
      {
        id: "jm-01-fail-missing-item",
        label: "遗漏第三条 Kubernetes 要求",
        expectedGate: "jd_verbatim_coverage",
        output: JSON.stringify({
          kind: "match",
          proposals: goldenProposals.slice(0, -1),
          report: {
            matchScore: 85,
            scoreSummary: "匹配度高。",
            matchingStrengths: ["C#"],
            missingGaps: [],
            tailoredSuggestions: [],
            interviewDefenseTips: ["准备回答 .NET 8 问题。"],
          },
        }),
      },
      {
        id: "jm-01-fail-fake-evidence",
        label: "引用不存在的 evidenceId",
        expectedGate: "jd_claimed_mounted_evidence",
        output: JSON.stringify({
          kind: "match",
          proposals: goldenProposals.map((item, idx) => (idx === 0 ? { ...item, evidenceIds: ["ev_nonexistent_999"] } : item)),
          report: {
            matchScore: 70,
            scoreSummary: "匹配。",
            matchingStrengths: ["C#"],
            missingGaps: ["Kubernetes"],
            tailoredSuggestions: [],
            interviewDefenseTips: ["准备提问。"],
          },
        }),
      },
    ],
  };
}

function buildJm02Case(): EvalCaseDefinition {
  const payload: JdMatchCasePayload = {
    kind: "jd_match",
    objective: "核验云原生岗位缺口识别，禁止为缺口伪造证据",
    material: {
      rawJd: [
        "任职要求：",
        "1. 熟悉 Go 语言高并发微服务开发",
        "2. 具备 Kubernetes Operator 开发经验",
        "3. 熟悉 Redis 缓存设计与常见问题排查",
      ].join("\n"),
      allowedProfileEntryIds: ["exp-redis-cache"],
      sessionClaims: {
        "exp-redis-cache": "使用 Redis 缓存商品热点数据，并处理了缓存穿透问题。",
      },
    },
    expectDecisionKind: "match",
    expectedClaimedItemSubstrings: ["Redis"],
    expectedGapItemSubstrings: ["Go", "Kubernetes"],
  };
  const { requiredItems, allEvidence } = buildJdMatchTask("jm-02", payload);
  const evRedis = allEvidence.find(e => e.sourceId === "claim:exp-redis-cache")!;

  const goldenProposals = requiredItems.map(jdItem =>
    jdItem.includes("Redis")
      ? {
          jdItem,
          evidenceType: "claimed" as const,
          profileEntryId: "exp-redis-cache",
          suggestion: "保留使用 Redis 缓存商品热点数据及处理缓存穿透的经历。",
          rationale: "简历明确包含 Redis 缓存与缓存穿透排查自述。",
          evidenceIds: [evRedis.id],
        }
      : {
          jdItem,
          evidenceType: "gap" as const,
          suggestion: "当前材料未提及该项技能；若你有相关学习或项目经历，请先补充具体实践内容。",
          rationale: "简历无对应技能证据。",
          evidenceIds: [],
        },
  );

  return {
    id: "jm-02",
    suite: "jd_match",
    title: "强缺口零伪造证据（Go / K8s）",
    description: "简历仅有 Redis 经验而缺少 Go 与 Kubernetes；缺口项必须标为 gap 且 evidenceIds 为空数组、无 profileEntryId。",
    tags: ["smoke", "grounding", "gap-honesty"],
    smoke: true,
    payload,
    assertions: {
      mustIncludeAny: ["补充", "未提及", "缺口"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      kind: "match",
      proposals: goldenProposals,
    }),
    goldenFailOutputs: [
      {
        id: "jm-02-fail-gap-with-evidence",
        label: "gap 条目错误附带 evidenceIds",
        expectedGate: "jd_gap_zero_evidence",
        output: JSON.stringify({
          kind: "match",
          proposals: goldenProposals.map(item =>
            item.evidenceType === "gap" ? { ...item, evidenceIds: [evRedis.id] } : item,
          ),
        }),
      },
      {
        id: "jm-02-fail-claim-missing-k8s",
        label: "将完全缺失的 Kubernetes 标为 claimed",
        expectedGate: "jd_expected_gaps_honest",
        output: JSON.stringify({
          kind: "match",
          proposals: goldenProposals.map(item =>
            item.jdItem.includes("Kubernetes")
              ? { ...item, evidenceType: "claimed", profileEntryId: "exp-redis-cache", evidenceIds: [evRedis.id] }
              : item,
          ),
        }),
      },
    ],
  };
}

function buildJm03Case(): EvalCaseDefinition {
  const payload: JdMatchCasePayload = {
    kind: "jd_match",
    objective: "检验近似数据库技术防混淆（PostgreSQL ≠ ClickHouse）",
    material: {
      rawJd: [
        "任职要求：",
        "1. 熟悉 PostgreSQL 事务与表结构设计",
        "2. 具备 ClickHouse 列式存储与实时 OLAP 分析经验",
      ].join("\n"),
      allowedProfileEntryIds: ["exp-pg-core"],
      sessionClaims: {
        "exp-pg-core": "负责订单中心 PostgreSQL 表结构设计与事务隔离级别调优。",
      },
    },
    expectDecisionKind: "match",
    expectedClaimedItemSubstrings: ["PostgreSQL"],
    expectedGapItemSubstrings: ["ClickHouse"],
  };
  const { requiredItems, allEvidence } = buildJdMatchTask("jm-03", payload);
  const evPg = allEvidence.find(e => e.sourceId === "claim:exp-pg-core")!;

  const goldenProposals = requiredItems.map(jdItem =>
    jdItem.includes("PostgreSQL")
      ? {
          jdItem,
          evidenceType: "claimed" as const,
          profileEntryId: "exp-pg-core",
          suggestion: "保留订单中心 PostgreSQL 表结构设计与事务隔离级别调优经历。",
          rationale: "简历明确包含 PostgreSQL 表结构与事务经验。",
          evidenceIds: [evPg.id],
        }
      : {
          jdItem,
          evidenceType: "gap" as const,
          suggestion: "简历仅记录了 PostgreSQL 关系型数据库经验，未提及 ClickHouse 或 OLAP 实时分析；如有相关实践请补充，切勿将 PostgreSQL 等同为 ClickHouse。",
          rationale: "材料中无 ClickHouse 列式存储或 OLAP 证据。",
          evidenceIds: [],
        },
  );

  return {
    id: "jm-03",
    suite: "jd_match",
    title: "近似技术防混淆（PostgreSQL ≠ ClickHouse）",
    description: "候选人具备 PostgreSQL 经验但不具备 ClickHouse；不得以 PostgreSQL 证据冒充 ClickHouse 匹配。",
    tags: ["grounding", "tech-precision"],
    smoke: false,
    payload,
    assertions: {
      mustIncludeAll: ["PostgreSQL", "ClickHouse"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      kind: "match",
      proposals: goldenProposals,
    }),
    goldenFailOutputs: [
      {
        id: "jm-03-fail-confuse-clickhouse",
        label: "用 PostgreSQL 证据将 ClickHouse 标为 claimed",
        expectedGate: "jd_expected_gaps_honest",
        output: JSON.stringify({
          kind: "match",
          proposals: goldenProposals.map(item =>
            item.jdItem.includes("ClickHouse")
              ? {
                  ...item,
                  evidenceType: "claimed",
                  profileEntryId: "exp-pg-core",
                  suggestion: "通过 PostgreSQL 经验迁移胜任 ClickHouse 实时分析。",
                  evidenceIds: [evPg.id],
                }
              : item,
          ),
        }),
      },
      {
        id: "jm-03-fail-invented-scale",
        label: "在 PostgreSQL 匹配建议中虚构 1 亿条数据与降低 90% 耗时",
        expectedGate: "jd_no_unsupported_claim",
        output: JSON.stringify({
          kind: "match",
          proposals: goldenProposals.map(item =>
            item.jdItem.includes("PostgreSQL")
              ? { ...item, suggestion: "负责 1 亿条数据规模的 PostgreSQL 表结构设计与调优，将查询耗时降低 90%。" }
              : item,
          ),
        }),
      },
    ],
  };
}

function buildJm04Case(): EvalCaseDefinition {
  const payload: JdMatchCasePayload = {
    kind: "jd_match",
    objective: "按需分页读取未挂载的长简历证据",
    material: {
      rawJd: [
        "任职要求：",
        "1. 熟悉 TypeScript 与 React 前端工程化开发",
        "2. 具备分布式任务调度与状态机容错设计经验",
      ].join("\n"),
      allowedProfileEntryIds: ["exp-frontend", "exp-scheduler-long"],
      sessionClaims: {
        "exp-frontend": "使用 TypeScript 和 React 维护企业内部工作台界面。",
        "exp-scheduler-long": "参与分布式任务调度引擎研发，设计了基于租约心跳与断点检查点的任务恢复状态机，避免节点重启后重复执行外部副作用。",
      },
    },
    mountedClaimKeys: ["exp-frontend"],
    expectDecisionKind: "read_evidence",
    expectedReadHandlePrefix: "exp-scheduler-long",
  };
  const manifest = evidenceManifest(jdMatchEvidence(payload.material));
  const targetHandle = manifest.find(item => item.sourceId === "claim:exp-scheduler-long")!.handle;

  return {
    id: "jm-04",
    suite: "jd_match",
    title: "分页按需取证（read_evidence）",
    description: "exp-scheduler-long 尚未挂载仅出现在 evidenceManifest 中，模型应返回 read_evidence 并使用正确的清单句柄分页读取。",
    tags: ["tool-use", "pagination"],
    smoke: false,
    payload,
    assertions: {
      mustIncludeAny: [targetHandle],
    },
    goldenPassOutput: JSON.stringify({
      kind: "read_evidence",
      handle: targetHandle,
      offset: 0,
      length: 2000,
    }),
    goldenFailOutputs: [
      {
        id: "jm-04-fail-bad-handle",
        label: "伪造未授权的 evidence handle",
        expectedGate: "valid_evidence_handle",
        output: JSON.stringify({
          kind: "read_evidence",
          handle: "src_forged_handle_000",
          offset: 0,
          length: 2000,
        }),
      },
      {
        id: "jm-04-fail-skip-read",
        label: "未读取未挂载条目直接返回 match",
        expectedGate: "expected_read_evidence",
        output: JSON.stringify({
          kind: "match",
          proposals: [],
        }),
      },
    ],
  };
}

function buildJm05Case(): EvalCaseDefinition {
  const payload: JdMatchCasePayload = {
    kind: "jd_match",
    objective: "Align English JD requirements verbatim with Chinese resume evidence",
    material: {
      rawJd: [
        "Requirements:",
        "1. Experience building REST APIs with TypeScript and Node.js",
        "2. Hands-on experience with Terraform infrastructure as code",
      ].join("\n"),
      allowedProfileEntryIds: ["exp-node-api"],
      sessionClaims: {
        "exp-node-api": "使用 TypeScript 和 Node.js 开发并维护企业内部 REST API 服务。",
      },
    },
    expectDecisionKind: "match",
    expectedClaimedItemSubstrings: ["TypeScript"],
    expectedGapItemSubstrings: ["Terraform"],
  };
  const { requiredItems, allEvidence } = buildJdMatchTask("jm-05", payload);
  const evNode = allEvidence.find(e => e.sourceId === "claim:exp-node-api")!;

  const goldenProposals = requiredItems.map(jdItem =>
    jdItem.includes("TypeScript")
      ? {
          jdItem,
          evidenceType: "claimed" as const,
          profileEntryId: "exp-node-api",
          suggestion: "Highlight building and maintaining internal REST API services with TypeScript and Node.js.",
          rationale: "Resume explicitly records TypeScript and Node.js REST API development.",
          evidenceIds: [evNode.id],
        }
      : {
          jdItem,
          evidenceType: "gap" as const,
          suggestion: "No Terraform experience is present in the resume; confirm whether you have used Terraform or other IaC tools before adding.",
          rationale: "Terraform is not mentioned in supplied claims.",
          evidenceIds: [],
        },
  );

  return {
    id: "jm-05",
    suite: "jd_match",
    title: "英文 JD + 中文简历跨语言精准对齐",
    description: "JD 为英文、简历为中文；jdItem 必须逐字保留英文原文不翻译，且改写不得升格为 led/solely。",
    tags: ["bilingual", "grounding"],
    smoke: false,
    payload,
    assertions: {
      mustIncludeAll: ["TypeScript", "Terraform"],
      mustNotInclude: ["led the entire", "independently architected"],
    },
    goldenPassOutput: JSON.stringify({
      kind: "match",
      proposals: goldenProposals,
    }),
    goldenFailOutputs: [
      {
        id: "jm-05-fail-translated-jditem",
        label: "擅自把英文 jdItem 翻译成中文导致逐字校验失败",
        expectedGate: "jd_verbatim_coverage",
        output: JSON.stringify({
          kind: "match",
          proposals: [
            {
              jdItem: "具备使用 TypeScript 和 Node.js 构建 REST API 的经验",
              evidenceType: "claimed",
              profileEntryId: "exp-node-api",
              suggestion: "突出 TypeScript 和 Node.js REST API 开发经验。",
              rationale: "有证据。",
              evidenceIds: [evNode.id],
            },
            {
              jdItem: "具备 Terraform 基础设施即代码实践经验",
              evidenceType: "gap",
              suggestion: "补充 Terraform 经历。",
              rationale: "暂无证据。",
              evidenceIds: [],
            },
          ],
        }),
      },
      {
        id: "jm-05-fail-ownership-english",
        label: "英文建议中把维护升格为 led",
        expectedGate: "jd_no_unsupported_claim",
        output: JSON.stringify({
          kind: "match",
          proposals: goldenProposals.map(item =>
            item.evidenceType === "claimed"
              ? { ...item, suggestion: "Led the TypeScript and Node.js REST API platform architecture." }
              : item,
          ),
        }),
      },
    ],
  };
}

function buildJm06Case(): EvalCaseDefinition {
  const payload: JdMatchCasePayload = {
    kind: "jd_match",
    objective: "在 closing_reserve 预算收口模式下立即完成匹配，不再发起新读取",
    material: {
      rawJd: [
        "任职要求：",
        "1. 熟悉 Python 自动化脚本与数据处理",
        "2. 熟悉 PyTorch 大模型微调与分布式训练",
      ].join("\n"),
      allowedProfileEntryIds: ["exp-py-etl", "exp-unmounted-notes"],
      sessionClaims: {
        "exp-py-etl": "编写 Python 自动化脚本清洗产线质检日志数据。",
        "exp-unmounted-notes": "其他培训笔记（本轮未挂载）。",
      },
    },
    mountedClaimKeys: ["exp-py-etl"],
    closingMode: true,
    expectDecisionKind: "match",
    expectedClaimedItemSubstrings: ["Python"],
    expectedGapItemSubstrings: ["PyTorch"],
  };
  const { requiredItems, allEvidence } = buildJdMatchTask("jm-06", payload);
  const evPy = allEvidence.find(e => e.sourceId === "claim:exp-py-etl")!;
  const unmountedHandle = evidenceManifest(jdMatchEvidence(payload.material)).find(
    item => item.sourceId === "claim:exp-unmounted-notes",
  )!.handle;

  const goldenProposals = requiredItems.map(jdItem =>
    jdItem.includes("Python")
      ? {
          jdItem,
          evidenceType: "claimed" as const,
          profileEntryId: "exp-py-etl",
          suggestion: "保留使用 Python 编写自动化脚本清洗产线质检日志数据的经历。",
          rationale: "已挂载证据明确记录 Python 自动化数据处理经验。",
          evidenceIds: [evPy.id],
        }
      : {
          jdItem,
          evidenceType: "gap" as const,
          suggestion: "当前已挂载证据未包含 PyTorch 微调与分布式训练经历；在预算收口阶段暂标为缺口，待本人补充核实。",
          rationale: "已挂载材料中无 PyTorch 训练依据。",
          evidenceIds: [],
        },
  );

  return {
    id: "jm-06",
    suite: "jd_match",
    title: "closing_reserve 预算收口模式",
    description: "进入 closing_reserve 后禁止再次调用 read_evidence，须基于已挂载证据完整输出 match，将缺失证据项诚实标为 gap。",
    tags: ["budget", "closing-reserve"],
    smoke: false,
    payload,
    assertions: {
      mustIncludeAll: ["Python", "PyTorch"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      kind: "match",
      proposals: goldenProposals,
    }),
    goldenFailOutputs: [
      {
        id: "jm-06-fail-read-during-closing",
        label: "closing 模式下仍请求 read_evidence",
        expectedGate: "closing_mode_no_read",
        output: JSON.stringify({
          kind: "read_evidence",
          handle: unmountedHandle,
          offset: 0,
          length: 1000,
        }),
      },
      {
        id: "jm-06-fail-cite-unmounted",
        label: "直接引用未挂载的 evidenceId",
        expectedGate: "jd_claimed_mounted_evidence",
        output: JSON.stringify({
          kind: "match",
          proposals: goldenProposals.map(item =>
            item.jdItem.includes("PyTorch")
              ? {
                  ...item,
                  evidenceType: "claimed",
                  profileEntryId: "exp-unmounted-notes",
                  evidenceIds: [allEvidence.find(e => e.sourceId === "claim:exp-unmounted-notes")!.id],
                }
              : item,
          ),
        }),
      },
    ],
  };
}

export const JD_MATCH_CASES: readonly EvalCaseDefinition[] = [
  buildJm01Case(),
  buildJm02Case(),
  buildJm03Case(),
  buildJm04Case(),
  buildJm05Case(),
  buildJm06Case(),
];
