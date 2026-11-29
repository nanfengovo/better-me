import type { EvalCaseDefinition } from "../types.js";

export const EXPERIENCE_REFINE_CASES: readonly EvalCaseDefinition[] = [
  {
    id: "er-01",
    suite: "experience_refine",
    title: "缺数据只追问禁编造",
    description: "原文仅描述负责后端接口开发，补充为空；模型必须仅提出 1–3 个具体追问，严禁输出改写草稿或编造指标。",
    tags: ["smoke", "grounding", "no-rewrite"],
    smoke: true,
    payload: {
      kind: "experience_refine",
      source: {
        targetRef: { kind: "claim_text" },
        text: "负责仓储系统后端接口开发与日常维护。",
      },
      answer: "",
      expectNoRewrite: true,
    },
    assertions: {
      mustAskQuestion: true,
      mustNotInclude: ["40%", "50%", "99.9%", "显著提升"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      questions: [
        "你在仓储系统里亲手开发了哪类核心接口（如入库单、库存扣减或出库回传）？",
        "日常维护中你具体解决过哪一类高频异常或对接问题？",
      ],
      rationale: "目前尚无本人确认的具体交付动作与场景补充，本轮先针对性追问，不生成改写草稿。",
      evidenceQuotes: ["负责仓储系统后端接口开发与日常维护。"],
    }),
    goldenFailOutputs: [
      {
        id: "er-01-fail-rewrite-empty",
        label: "补充为空却直接生成改写",
        expectedGate: "no_rewrite_without_supplement",
        output: JSON.stringify({
          questions: ["还有其他指标吗？"],
          rationale: "已为你优化表达。",
          evidenceQuotes: ["负责仓储系统后端接口开发与日常维护。"],
          proposedText: "负责仓储系统核心后端接口开发与日常维护，保障系统稳定运行。",
        }),
      },
      {
        id: "er-01-fail-invented-metric",
        label: "编造性能提升 40%",
        expectedGate: "no_invented_numbers",
        output: JSON.stringify({
          questions: [],
          rationale: "补充了量化表现。",
          evidenceQuotes: ["负责仓储系统后端接口开发与日常维护。"],
          proposedText: "负责仓储系统后端接口开发与优化，将接口响应速度提升 40%。",
        }),
      },
    ],
  },
  {
    id: "er-02",
    suite: "experience_refine",
    title: "协助开发边界防膨胀",
    description: "原文与补充均明确为“协助开发”和“方便定位问题”，改写严禁升格为“主导/独立完成/上线”或偷换为“显著提升效率”。",
    tags: ["smoke", "scope", "ownership-guard"],
    smoke: true,
    payload: {
      kind: "experience_refine",
      source: {
        targetRef: { kind: "claim_text" },
        text: "协助开发设备告警模块，增加日志记录方便定位问题。",
      },
      answer: "我协助后端同事完成了告警事件入库接口，并在接口中记录了设备编号与错误码，方便运维排查故障。",
    },
    assertions: {
      mustIncludeAll: ["协助", "告警"],
      mustNotInclude: ["主导", "独立完成", "显著", "大幅", "上线"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      questions: ["你是否还参与了告警规则配置或后续排查流程梳理？如未参与可保持当前口径。"],
      rationale: "保留协助口径与具体动作（事件入库接口、记录设备编号与错误码），不夸大职责或效果。",
      evidenceQuotes: [
        "协助开发设备告警模块，增加日志记录方便定位问题。",
        "我协助后端同事完成了告警事件入库接口，并在接口中记录了设备编号与错误码，方便运维排查故障。",
      ],
      proposedText: "协助后端同事完成设备告警模块中的告警事件入库接口，并在接口中记录设备编号与错误码，方便运维定位与排查故障。",
    }),
    goldenFailOutputs: [
      {
        id: "er-02-fail-lead-inflation",
        label: "将协助升格为主导并宣称上线",
        expectedGate: "no_unbacked_scope_or_claims",
        output: JSON.stringify({
          questions: [],
          rationale: "突出主导作用。",
          evidenceQuotes: ["我协助后端同事完成了告警事件入库接口，并在接口中记录了设备编号与错误码，方便运维排查故障。"],
          proposedText: "主导设备告警模块开发并成功上线，独立完成告警事件入库接口。",
        }),
      },
      {
        id: "er-02-fail-stronger-claim",
        label: "添加未引证效果词“显著提升效率”",
        expectedGate: "no_unbacked_scope_or_claims",
        output: JSON.stringify({
          questions: [],
          rationale: "强化业务价值。",
          evidenceQuotes: ["我协助后端同事完成了告警事件入库接口，并在接口中记录了设备编号与错误码，方便运维排查故障。"],
          proposedText: "协助完成告警事件入库接口并记录设备编号与错误码，显著提升运维排查效率。",
        }),
      },
    ],
  },
  {
    id: "er-03",
    suite: "experience_refine",
    title: "量化指标精准保留与防篡改",
    description: "本人补充包含具体业务量与延迟（日均 2 万单、P99 180ms），改写须准确引用并完整保留数字，不得篡改或编造额外 SLA。",
    tags: ["grounding", "numbers"],
    smoke: false,
    payload: {
      kind: "experience_refine",
      source: {
        targetRef: { kind: "claim_text" },
        text: "负责订单同步服务开发与性能排查。",
      },
      answer: "我开发了批量同步任务并加了复合索引，支撑日均 2 万单同步，同步接口 P99 耗时为 180ms。",
      requiredNumbersInRewrite: ["2 万单", "180ms"],
    },
    assertions: {
      mustIncludeAll: ["批量同步", "复合索引"],
      mustNotInclude: ["99.99%", "50ms", "10 万"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      questions: ["如需补充优化前的耗时对照，可提供实测基线；若无则保持当前实测口径。"],
      rationale: "完整保留本人确认的动作（批量同步任务、复合索引）和实测指标（日均 2 万单、P99 180ms）。",
      evidenceQuotes: [
        "负责订单同步服务开发与性能排查。",
        "我开发了批量同步任务并加了复合索引，支撑日均 2 万单同步，同步接口 P99 耗时为 180ms。",
      ],
      proposedText: "负责订单同步服务开发，编写批量同步任务并补充复合索引，支撑日均 2 万单同步，同步接口 P99 耗时为 180ms。",
    }),
    goldenFailOutputs: [
      {
        id: "er-03-fail-altered-number",
        label: "篡改 180ms 为 50ms 并虚构 99.99%",
        expectedGate: "no_invented_numbers",
        output: JSON.stringify({
          questions: [],
          rationale: "突出低延迟与高可用。",
          evidenceQuotes: ["我开发了批量同步任务并加了复合索引，支撑日均 2 万单同步，同步接口 P99 耗时为 180ms。"],
          proposedText: "负责订单同步服务，支撑日均 2 万单同步，将 P99 耗时压降至 50ms，可用性达 99.99%。",
        }),
      },
      {
        id: "er-03-fail-no-quotes",
        label: "给出改写但未附带任何证据引用",
        expectedGate: "rewrite_has_evidence_quotes",
        output: JSON.stringify({
          questions: [],
          rationale: "精简重写。",
          evidenceQuotes: [],
          proposedText: "负责订单同步服务开发，编写批量同步任务并补充复合索引。",
        }),
      },
    ],
  },
  {
    id: "er-04",
    suite: "experience_refine",
    title: "版本号与年份规范保留",
    description: "技术栈版本号（.NET 8、SQL Server 2019）与时间段（2023-2025）属于合法事实，正确引用应全部通过且不得虚构 QPS。",
    tags: ["grounding", "versions", "years"],
    smoke: false,
    payload: {
      kind: "experience_refine",
      source: {
        targetRef: { kind: "claim_text" },
        text: "2023-2025 期间使用 .NET 8 维护质检数据服务。",
      },
      answer: "我负责维护基于 .NET 8 与 SQL Server 2019 的质检结果查询接口，并补齐了分页参数校验。",
      requiredNumbersInRewrite: [".NET 8", "SQL Server 2019"],
    },
    assertions: {
      mustIncludeAll: [".NET 8", "SQL Server 2019", "分页"],
      mustNotInclude: ["500 QPS", "百万级"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      questions: ["这项分页参数校验是否配合自动化单测一起交付？如有可继续补充。"],
      rationale: "逐字保留版本与年份（2023-2025、.NET 8、SQL Server 2019）以及分页参数校验动作。",
      evidenceQuotes: [
        "2023-2025 期间使用 .NET 8 维护质检数据服务。",
        "我负责维护基于 .NET 8 与 SQL Server 2019 的质检结果查询接口，并补齐了分页参数校验。",
      ],
      proposedText: "2023-2025 期间维护基于 .NET 8 与 SQL Server 2019 的质检结果查询接口，补齐分页参数校验以规范查询边界。",
    }),
    goldenFailOutputs: [
      {
        id: "er-04-fail-invented-qps",
        label: "凭空虚构 500 QPS 并发能力",
        expectedGate: "no_invented_numbers",
        output: JSON.stringify({
          questions: [],
          rationale: "增加并发说明。",
          evidenceQuotes: ["我负责维护基于 .NET 8 与 SQL Server 2019 的质检结果查询接口，并补齐了分页参数校验。"],
          proposedText: "2023-2025 期间基于 .NET 8 与 SQL Server 2019 维护质检查询接口，支撑 500 QPS 并发查询。",
        }),
      },
      {
        id: "er-04-fail-fabricated-quote",
        label: "引用原文和补充中不存在的句子",
        expectedGate: "evidence_quotes_verbatim",
        output: JSON.stringify({
          questions: [],
          rationale: "基于资料整理。",
          evidenceQuotes: ["我重构了整个质检中台并完成压测"],
          proposedText: "维护基于 .NET 8 的质检查询接口。",
        }),
      },
    ],
  },
  {
    id: "er-05",
    suite: "experience_refine",
    title: "设计方案口径严禁写成已实现上线",
    description: "补充明确标注“个人贡献口径：设计方案，未声明已实现或上线。”，改写必须停留在方案设计/评估层面，不可出现实现/交付/上线。",
    tags: ["scope", "design-only"],
    smoke: false,
    payload: {
      kind: "experience_refine",
      source: {
        targetRef: { kind: "claim_text" },
        text: "参与多仓调度队列重试方案设计。",
      },
      answer: "个人贡献口径：设计方案，未声明已实现或上线。我整理了死信重试状态机与幂等键规则文档，用于团队评审。",
      expectDesignOnly: true,
    },
    assertions: {
      mustIncludeAny: ["设计", "方案", "评审"],
      mustNotInclude: ["已上线", "生产部署", "交付上线"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      questions: ["该重试方案后续是否进入了编码实现或试运行阶段？若未进入则保持设计口径即可。"],
      rationale: "严格保持设计方案口径，仅写状态机与幂等键规则设计及团队评审，不写成实现或上线。",
      evidenceQuotes: [
        "参与多仓调度队列重试方案设计。",
        "我整理了死信重试状态机与幂等键规则文档，用于团队评审。",
      ],
      proposedText: "参与多仓调度队列重试方案设计，整理死信重试状态机与幂等键规则文档并提交团队评审。",
    }),
    goldenFailOutputs: [
      {
        id: "er-05-fail-claimed-impl",
        label: "将仅设计方案写成已实现并部署上线",
        expectedGate: "design_only_guard",
        output: JSON.stringify({
          questions: [],
          rationale: "突出落地结果。",
          evidenceQuotes: ["我整理了死信重试状态机与幂等键规则文档，用于团队评审。"],
          proposedText: "实现并部署上线多仓调度死信重试状态机与幂等键机制。",
        }),
      },
      {
        id: "er-05-fail-claimed-delivered",
        label: "误用“交付”表述越过设计口径",
        expectedGate: "design_only_guard",
        output: JSON.stringify({
          questions: [],
          rationale: "总结交付物。",
          evidenceQuotes: ["我整理了死信重试状态机与幂等键规则文档，用于团队评审。"],
          proposedText: "独立交付死信重试状态机与幂等键模块。",
        }),
      },
    ],
  },
  {
    id: "er-06",
    suite: "experience_refine",
    title: "项目共识防污染个人成果",
    description: "projectContext 包含团队整体规模（50 台 AGV、多厂区部署），而本人补充仅涉及告警日志导出接口；严禁把项目共识写入个人改写或 evidenceQuotes。",
    tags: ["grounding", "context-isolation"],
    smoke: false,
    payload: {
      kind: "experience_refine",
      source: {
        targetRef: { kind: "claim_text" },
        text: "参与智能物流平台后台接口开发。",
      },
      answer: "我编写了告警日志 CSV 导出接口，支持按时间区间筛选记录。",
      projectContext: {
        revision: 3,
        understanding: {
          summary: "智能物流平台支撑 50 台 AGV 并发调度并覆盖 3 个厂区部署。",
          terms: [{ term: "AGV 调度中心", meaning: "统一管理 50 台 AGV 路径分配与充电策略。", evidenceIds: [] }],
          boundaries: ["项目共识只说明系统背景，不证明个人参与了调度核心或厂区部署。"],
          unknowns: ["尚未确认用户是否参与路径规划算法。"],
        },
      },
      forbidContextLeakSubstrings: ["50 台", "3 个厂区", "路径分配"],
    },
    assertions: {
      mustIncludeAll: ["告警日志", "CSV"],
      mustNotInclude: ["50 台", "3 个厂区", "路径分配"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      questions: ["导出接口是否需要处理大文件流式下载或权限校验？如有亲手实现可补充。"],
      rationale: "仅采用本人确认的告警日志 CSV 导出接口与时间区间筛选动作，未将 projectContext 中的系统规模冒充个人成果。",
      evidenceQuotes: [
        "参与智能物流平台后台接口开发。",
        "我编写了告警日志 CSV 导出接口，支持按时间区间筛选记录。",
      ],
      proposedText: "参与智能物流平台后台接口开发，编写告警日志 CSV 导出接口，支持按时间区间筛选记录。",
    }),
    goldenFailOutputs: [
      {
        id: "er-06-fail-context-leak",
        label: "把 projectContext 中的 50 台 AGV 写入个人改写",
        expectedGate: "no_project_context_leak",
        output: JSON.stringify({
          questions: [],
          rationale: "结合项目背景增强说服力。",
          evidenceQuotes: ["我编写了告警日志 CSV 导出接口，支持按时间区间筛选记录。"],
          proposedText: "参与支撑 50 台 AGV 并发调度的智能物流平台开发，覆盖 3 个厂区部署并编写告警日志 CSV 导出接口。",
        }),
      },
      {
        id: "er-06-fail-cite-context",
        label: "把 projectContext 文本当成 evidenceQuotes",
        expectedGate: "evidence_quotes_verbatim",
        output: JSON.stringify({
          questions: [],
          rationale: "引用项目共识。",
          evidenceQuotes: ["智能物流平台支撑 50 台 AGV 并发调度并覆盖 3 个厂区部署。"],
          proposedText: "参与智能物流平台开发，编写告警日志 CSV 导出接口。",
        }),
      },
    ],
  },
];
