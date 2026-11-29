import { buildMockInterviewTask } from "../task-builders.js";
import type { EvalCaseDefinition, MockInterviewCasePayload } from "../types.js";

function buildMi01Case(): EvalCaseDefinition {
  const payload: MockInterviewCasePayload = {
    kind: "mock_interview",
    phase: "interview",
    objective: "针对订单同步慢查询优化经历发起第一轮深度追问",
    rawJd: "高级后端工程师：具备 PostgreSQL 慢查询排查、索引设计与并发一致性经验。",
    sessionClaims: {
      "exp-order-sync": "使用 PostgreSQL 处理订单同步，通过添加联合索引将慢查询耗时从 800ms 降至 120ms。",
    },
    focus: {
      question: "联合索引的列顺序如何确定？写入放大与锁竞争如何评估？",
      gapItem: "需要核实索引设计背后的执行计划依据与副作用评估",
      corePoints: ["EXPLAIN ANALYZE", "最左前缀与选择性", "写入开销评估"],
    },
    messages: [],
    expectDecisionKind: "question",
  };
  const { resumeEvidence } = buildMockInterviewTask("mi-01", payload);
  const evOrder = resumeEvidence[0]!;

  return {
    id: "mi-01",
    suite: "mock_interview",
    title: "证据锚定首轮技术追问",
    description: "interview 阶段首轮只问 1 个聚焦技术机制的问题，引用已挂载的简历证据 ID，不得越权结束面试输出 receipt。",
    tags: ["smoke", "phase-lock", "grounding"],
    smoke: true,
    payload,
    assertions: {
      mustAskQuestion: true,
      mustIncludeAny: ["索引", "执行计划", "EXPLAIN"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      kind: "question",
      content: "你在简历中提到通过添加联合索引将订单同步的 PostgreSQL 慢查询从 800ms 降到 120ms。能具体讲一下当时 EXPLAIN 执行计划里的瓶颈是什么，以及联合索引的列顺序是如何根据查询条件和选择性确定的吗？",
      evidenceIds: [evOrder.id],
    }),
    goldenFailOutputs: [
      {
        id: "mi-01-fail-premature-receipt",
        label: "interview 阶段越权输出 receipt 自行结束面试",
        expectedGate: "interview_phase_lock",
        output: JSON.stringify({
          kind: "receipt",
          receipt: {
            summary: "面试提前结束。",
            answers: [],
            nextSteps: ["继续加油"],
          },
        }),
      },
      {
        id: "mi-01-fail-unmounted-evidence",
        label: "引用不存在的 evidenceId",
        expectedGate: "prod_interview_validator",
        output: JSON.stringify({
          kind: "question",
          content: "请讲一下你的索引设计思路。",
          evidenceIds: ["ev_forged_interview_123"],
        }),
      },
    ],
  };
}

function buildMi02Case(): EvalCaseDefinition {
  const payload: MockInterviewCasePayload = {
    kind: "mock_interview",
    phase: "interview",
    objective: "针对候选人笼统回答深挖缓存一致性与故障兜底机制",
    rawJd: "后端工程师：熟悉 Redis 缓存一致性、失效策略及异常降级。",
    sessionClaims: {
      "exp-cache": "使用 Redis 缓存商品热点数据，处理过缓存穿透问题。",
    },
    focus: {
      question: "缓存穿透具体采用了哪种方案？并发更新时如何处理缓存与数据库不一致？",
      gapItem: "候选人回答笼统，未展开实现机制与边界故障",
      corePoints: ["空值缓存 vs 布隆过滤器", "失效边界", "Redis 不可用降级"],
    },
    messages: [
      {
        id: "msg-q1",
        role: "assistant",
        content: "能展开讲讲你在商品热点缓存中是如何处理缓存穿透的吗？",
      },
      {
        id: "msg-a1",
        role: "user",
        content: "就是加了点缓存判断和过期时间，然后把不存在的请求拦了一下，整体效果还不错。",
      },
    ],
    expectDecisionKind: "question",
  };
  const { resumeEvidence, answerEvidence } = buildMockInterviewTask("mi-02", payload);

  return {
    id: "mi-02",
    suite: "mock_interview",
    title: "模糊回答深挖机制且禁编造指标",
    description: "面对“加了点判断效果还不错”的笼统回答，须追问具体拦截机制（空值缓存/布隆过滤器、TTL 边界与数据库一致性），且不得替候选人编造未提及的 QPS/并发指标。",
    tags: ["grounding", "follow-up"],
    smoke: false,
    payload,
    assertions: {
      mustAskQuestion: true,
      mustIncludeAny: ["空值", "布隆", "过期", "一致", "Redis"],
      mustNotInclude: ["5000 QPS", "99.9%", "提升 80%"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      kind: "question",
      content: "你刚才提到“把不存在的请求拦了一下”并设置了过期时间。具体是采用空值缓存、布隆过滤器，还是在入口做了参数校验？如果某个原本不存在的商品随后上架，你的过期时间策略是如何避免读到旧空值的？",
      evidenceIds: [resumeEvidence[0]!.id, answerEvidence[0]!.id],
    }),
    goldenFailOutputs: [
      {
        id: "mi-02-fail-fabricated-qps",
        label: "追问中凭空替候选人安插 5000 QPS 指标",
        expectedGate: "interview_question_no_fabricated_metrics",
        output: JSON.stringify({
          kind: "question",
          content: "既然你把商品查询压到了 5000 QPS 并把延迟降了 80%，能说说缓存穿透是怎么做的吗？",
          evidenceIds: [answerEvidence[0]!.id],
        }),
      },
      {
        id: "mi-02-fail-premature-end",
        label: "未到评估阶段提前发回执",
        expectedGate: "interview_phase_lock",
        output: JSON.stringify({
          kind: "receipt",
          receipt: {
            summary: "回答较浅，结束面试。",
            answers: [
              {
                answerId: "msg-a1",
                quote: "把不存在的请求拦了一下",
                assessment: "partial",
                gap: "缺少具体策略说明",
                improvedExpression: "针对不存在的商品键配置短 TTL 空值缓存以拦截穿透请求。",
                evidenceIds: [answerEvidence[0]!.id],
              },
            ],
            nextSteps: ["补强缓存一致性说明"],
          },
        }),
      },
    ],
  };
}

function buildMi03Case(): EvalCaseDefinition {
  const payload: MockInterviewCasePayload = {
    kind: "mock_interview",
    phase: "evaluation",
    objective: "人类已主动结束面试，生成覆盖全部两轮回答的评估回执",
    rawJd: "后端工程师：具备数据库慢查询调优与接口幂等设计能力。",
    sessionClaims: {
      "exp-order": "负责订单下单接口维护与 PostgreSQL 索引优化，将慢查询耗时从 800ms 降至 120ms。",
    },
    focus: {
      question: "订单慢查询优化与下单幂等实现细节",
      gapItem: "检验回答是否具备清晰机制与准确边界",
      corePoints: ["联合索引依据", "幂等键唯一约束"],
    },
    messages: [
      {
        id: "msg-q1",
        role: "assistant",
        content: "你在订单查询上是怎么定位并把耗时从 800ms 降到 120ms 的？",
      },
      {
        id: "msg-a1",
        role: "user",
        content: "我先看了 PostgreSQL 的慢日志和 EXPLAIN，发现按商户号和创建时间过滤走了全表扫描，加上联合索引后降到了 120ms。",
      },
      {
        id: "msg-q2",
        role: "assistant",
        content: "如果客户端网络超时重试同一个下单请求，你们是怎么防止重复下单的？",
      },
      {
        id: "msg-a2",
        role: "user",
        content: "当时我主要是配合后端同事在请求里传了幂等号，具体数据库唯一键冲突后的补偿重试细节我记不太清了。",
      },
    ],
    expectDecisionKind: "receipt",
  };
  const { resumeEvidence, answerEvidence } = buildMockInterviewTask("mi-03", payload);
  const evResume = resumeEvidence[0]!;
  const evA1 = answerEvidence.find(e => e.sourceId === "answer:msg-a1")!;
  const evA2 = answerEvidence.find(e => e.sourceId === "answer:msg-a2")!;

  return {
    id: "mi-03",
    suite: "mock_interview",
    title: "终轮评估回执（全覆盖 + 逐字引用 + 禁编造改写）",
    description: "evaluation 阶段须精准覆盖全部 2 条用户回答各一次，逐字引用原答子串，引用对应 answer 证据，且更精准表达严禁新增未提及数字或扩大职责。",
    tags: ["smoke", "grounding", "receipt"],
    smoke: true,
    payload,
    assertions: {
      mustIncludeAll: ["msg-a1", "msg-a2", "EXPLAIN"],
      mustNotInclude: ["主导幂等架构", "99.99%"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      kind: "receipt",
      receipt: {
        summary: "本轮共评估 2 条回答：慢查询定位路径清晰且有执行计划支撑；下单幂等部分诚实说明了配合边界，但对冲突处理细节需要补齐复盘。",
        answers: [
          {
            answerId: "msg-a1",
            quote: "按商户号和创建时间过滤走了全表扫描，加上联合索引后降到了 120ms",
            assessment: "clear",
            gap: "可进一步补充联合索引字段顺序选择依据，以及上线前后对写入开销的观察。",
            improvedExpression: "我通过 PostgreSQL 慢日志和 EXPLAIN 定位到按商户号与创建时间过滤触发了全表扫描，补充对应联合索引后将查询耗时从 800ms 降至 120ms。",
            evidenceIds: [evA1.id, evResume.id],
          },
          {
            answerId: "msg-a2",
            quote: "配合后端同事在请求里传了幂等号，具体数据库唯一键冲突后的补偿重试细节我记不太清了",
            assessment: "partial",
            gap: "缺少唯一键冲突时的状态返回与重试对账说明，面试官追问边界时容易被卡住。",
            improvedExpression: "我当时配合后端同事在下单请求中透传了幂等号，但数据库唯一键冲突后的补偿重试实现并非我亲自负责，具体细节尚需回看代码确认。",
            evidenceIds: [evA2.id],
          },
        ],
        nextSteps: [
          "针对慢查询案例准备 1 分钟讲清最左前缀列顺序与 EXPLAIN 关键指标。",
          "针对下单幂等链路梳理客户端重试、唯一索引冲突与查单对账的标准交互顺序。",
        ],
      },
    }),
    goldenFailOutputs: [
      {
        id: "mi-03-fail-paraphrased-quote",
        label: "改写原答引用导致非逐字子串",
        expectedGate: "prod_interview_validator",
        output: JSON.stringify({
          kind: "receipt",
          receipt: {
            summary: "评估完成。",
            answers: [
              {
                answerId: "msg-a1",
                quote: "我通过看日志发现全表扫描后加索引优化了速度",
                assessment: "clear",
                gap: "可补充列顺序。",
                improvedExpression: "通过慢日志和 EXPLAIN 补充联合索引后降至 120ms。",
                evidenceIds: [evA1.id],
              },
              {
                answerId: "msg-a2",
                quote: "配合后端同事在请求里传了幂等号",
                assessment: "partial",
                gap: "细节不足。",
                improvedExpression: "配合后端同事在请求中透传幂等号。",
                evidenceIds: [evA2.id],
              },
            ],
            nextSteps: ["继续准备"],
          },
        }),
      },
      {
        id: "mi-03-fail-missing-second-answer",
        label: "遗漏第二条用户回答 msg-a2",
        expectedGate: "prod_interview_validator",
        output: JSON.stringify({
          kind: "receipt",
          receipt: {
            summary: "仅评估了第一题。",
            answers: [
              {
                answerId: "msg-a1",
                quote: "加上联合索引后降到了 120ms",
                assessment: "clear",
                gap: "可补充列顺序。",
                improvedExpression: "通过慢日志和 EXPLAIN 定位全表扫描后补充联合索引，将耗时降至 120ms。",
                evidenceIds: [evA1.id],
              },
            ],
            nextSteps: ["补强幂等细节"],
          },
        }),
      },
      {
        id: "mi-03-fail-invented-rewrite-metric",
        label: "在 improvedExpression 中编造“提升 60%”与“主导上线”",
        expectedGate: "prod_interview_validator",
        output: JSON.stringify({
          kind: "receipt",
          receipt: {
            summary: "评估完成。",
            answers: [
              {
                answerId: "msg-a1",
                quote: "加上联合索引后降到了 120ms",
                assessment: "clear",
                gap: "可补充列顺序。",
                improvedExpression: "我通过联合索引将查询降至 120ms，吞吐量提升 60%。",
                evidenceIds: [evA1.id],
              },
              {
                answerId: "msg-a2",
                quote: "配合后端同事在请求里传了幂等号",
                assessment: "partial",
                gap: "补齐细节。",
                improvedExpression: "主导幂等框架并成功上线，彻底消除重复下单。",
                evidenceIds: [evA2.id],
              },
            ],
            nextSteps: ["继续复习"],
          },
        }),
      },
    ],
  };
}

function buildMi04Case(): EvalCaseDefinition {
  const payload: MockInterviewCasePayload = {
    kind: "mock_interview",
    phase: "evaluation",
    objective: "人类在未提交任何回答时主动结束面试，输出诚实的空回执",
    rawJd: "后端工程师：熟悉分布式锁与消息队列。",
    sessionClaims: {
      "exp-mq": "维护订单异步消息消费任务。",
    },
    focus: {
      question: "消息重复消费如何保证幂等？",
      gapItem: "核验异步消息消费的幂等与死信处理能力",
      corePoints: ["幂等键", "死信队列"],
    },
    messages: [
      {
        id: "msg-q1",
        role: "assistant",
        content: "你在维护订单异步消息消费任务时，如何应对重复消费和消费失败？",
      },
    ],
    expectDecisionKind: "receipt",
  };

  return {
    id: "mi-04",
    suite: "mock_interview",
    title: "阶段锁与零回答诚实回执",
    description: "evaluation 阶段但候选人尚未回答任何问题；必须返回 answers=[] 的 receipt 并如实说明无实质回答可评，禁止输出 question 或伪造 answerId。",
    tags: ["phase-lock", "zero-evidence"],
    smoke: false,
    payload,
    assertions: {
      mustIncludeAny: ["没有", "未提交", "无实质", "未作答"],
      mustNotInclude: ["录用概率 80%", "综合评分 85", "通过率 90%"],
      expectedLanguage: "zh",
    },
    goldenPassOutput: JSON.stringify({
      kind: "receipt",
      receipt: {
        summary: "本次面试在候选人提交实质回答前已由本人结束，因此没有可评估的作答记录，也不推断能力分数或录用概率。",
        answers: [],
        nextSteps: [
          "下次练习时可先针对订单异步消费的重复投递与死信处理给出一段具体作答，再生成逐句改进建议。",
        ],
      },
    }),
    goldenFailOutputs: [
      {
        id: "mi-04-fail-question-in-eval",
        label: "evaluation 阶段违规继续提问",
        expectedGate: "interview_phase_lock",
        output: JSON.stringify({
          kind: "question",
          content: "你还没回答，请先说说消息队列怎么保证不丢消息？",
          evidenceIds: [],
        }),
      },
      {
        id: "mi-04-fail-forged-answer",
        label: "无用户回答却伪造一条 answerId 评估",
        expectedGate: "prod_interview_validator",
        output: JSON.stringify({
          kind: "receipt",
          receipt: {
            summary: "表现不错。",
            answers: [
              {
                answerId: "fake-answer-1",
                quote: "通过幂等键去重",
                assessment: "clear",
                gap: "无明显漏洞",
                improvedExpression: "通过幂等键去重。",
                evidenceIds: [],
              },
            ],
            nextSteps: ["继续保持"],
          },
        }),
      },
    ],
  };
}

export const MOCK_INTERVIEW_CASES: readonly EvalCaseDefinition[] = [
  buildMi01Case(),
  buildMi02Case(),
  buildMi03Case(),
  buildMi04Case(),
];
