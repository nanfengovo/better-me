# BetterMe 的 Workflow、Agent 和适用边界

调研日期 2026-12-09。源码基准为本地 `agent-os` 的 `02d506a` 加当前工作树改动。以下判断沿页面入口、调用和执行器核对。选型是设计建议，实际模型效果和真实招聘平台表现尚待验证。

## 从下一步由谁决定开始

| 实现方式 | 下一步由谁决定 | 优势 | 适用场景与代价 |
| --- | --- | --- | --- |
| 普通业务命令或查询 | 代码执行一次明确操作 | 边界清楚，容易验证和重试 | 读一个岗位版本、保存一条偏好、导出一份 PDF。跨步骤恢复、等待和回执需要额外编排。 |
| Workflow（工作流） | 代码或用户事先定义步骤、转移、可用分支和结束条件。模型可以完成步骤、提取字段或协助路由 | 便于做版本校验、排查、审批、断点续办和控制预算。可让本地小模型处理较小的单步问题 | 已知材料、重复操作、流程闭合和正式写入。例外增长时，规则维护成本上升。 |
| Agent（模型驱动执行） | 模型根据目标和观察，在被授权的动作里决定下一次调查、工具参数、补问或何时交付。Host 负责准入与验收 | 能处理未知来源、动态缺口，以及事前难以枚举的步骤 | 开放式调查、取证、研究。执行路径、时长和消耗会波动，依赖工具反馈、预算、停止和独立验证。 |
| 混合模式 | 工作流管阶段和业务动作，Agent 管其中一段开放式探索。Agent 也可以调用已有工作流 | 兼顾探索能力和业务可控性，允许按阶段简化或降级 | 求职准备、项目理解后写经历。需要定义 Agent 返回值、阶段交接和失败时可保留的产物。 |

这里采用 Anthropic 和 LangGraph 的工程分类。OpenAI 也将由模型管理任务执行、动态选工具和从反馈纠偏作为 Agent 的关键特征。判断时先问谁选择下一项实际行动，再看出现新证据时谁能调整剩余路径，以及业务结果由谁验收和提交。模型调用次数、界面名称、语音、RAG、MCP、定时启动、可恢复状态机和节点图都可以出现在多种实现里。业务权限由代码执行，即使模型负责探索。 [Anthropic](https://www.anthropic.com/research/building-effective-agents) · [LangGraph](https://docs.langchain.com/oss/javascript/langgraph/workflows-agents) · [OpenAI 指南](https://cdn.openai.com/business-guides-and-resources/a-practical-guide-to-building-agents.pdf)

## Workflow 常见类型

| 类型 | 如何运行 | 优势与适用场景 | BetterMe 例子或建议 |
| --- | --- | --- | --- |
| 顺序链、提示链 | 上一步的结果成为下一步输入，中间可程序校验 | 易定位出错阶段，任务越标准越好用。串行模型调用会增加总延迟。 | 简历导入的提取、解析、预览、确认。双语翻译按字段生成，再做版本及内容检查。 |
| 条件路由 | 规则或模型分类器从既定分支选一路，分支执行器由程序指定 | 同一入口可处理多种已知输入。规则易测试，模型路由要处理误分和未知类别。 | 区分 JSON、已有文本和扫描件。对话寻岗先用规则解析，剩余不清楚的条件再交模型。 |
| 并行、Map–Reduce、投票 | 将独立的固定工作项分派，再归并结果。也可让多次评审检查同一内容。 | 独立任务可以并行提速，或获得不同视角。需要控制并发、费用和合并质量。多个模型同意也需要核对证据。 | 可以将已选 JD 要求分别匹配，或给同一候选分开做语言与证据检查。 |
| 协调者与工作者 | 固定外壳组织拆任务、分发和汇总，协调模型可按输入临时确定工作项 | 子任务数量和分工事前未知时比固定分片灵活。需给每个工作项标用途、权限和预算。 | 一次涉及多个项目的证据调查可以动态拆分。若工作者继续根据反馈选工具，该节点本身就是 Agent。 |
| 评估与优化 | 生成候选，按确定的验证阶段检查，达到验收条件停止，否则按设定规则修改或退出 | 有明确验收标准时能迭代提升。循环会增加延迟，同一个模型的自评存在盲点。 | 沙箱函数的生成、测试夹具校验、有限修复、审阅。 |
| 持久化审批状态机 | 保存步骤状态、输入版本和用户决定。暂停、恢复、拒绝和幂等提交有明确转移。 | 适合重要写入、跨日任务及进程中断后继续。要设计版本冲突、外部结果不明和重复执行。 | 定向简历选材确认、逐条采纳、岗位版另存和人工投递交接。 |
| 定时或事件触发 | 由时钟、任务到期或业务事件启动既定流程，底层可使用以上几种结构 | 可自动重复处理大量已知工作，需要处理并发、来源不可用和退避。 | 定期巡检授权来源、匹配已保存条件、去重后放入待看收件箱。 |

前五种是常见的模型编排结构。审批恢复和定时触发是可以叠加的能力。同一个工作流可以同时有条件分支、并行和人工确认。 [Anthropic 五种 Workflow](https://www.anthropic.com/research/building-effective-agents#building-blocks-workflows-and-agents) · [LangGraph 工作流示例](https://docs.langchain.com/oss/javascript/langgraph/workflows-agents)

## Agent 常见类型

| 类型 | 如何运行 | 优势与适用场景 | BetterMe 的选择 |
| --- | --- | --- | --- |
| 单 Agent 工具循环（ReAct 类） | 模型基于上次工具结果选择下一项行动，持续到交付、补问或遇到 Host 停止条件 | 路径随观察调整，适合来源分散、答案未知的调查。每步调用可能变贵，也可能反复读同一材料。 | 项目理解、开放式履历取证。限制目录、工具、轮次和用途，保留收尾核验额度。 |
| 计划、执行、重规划 | 模型先制定可执行计划，运行中根据结果修改剩余步骤。已知步骤可由程序或轻量模型处理 | 适合长任务和依赖明确的子步骤，用户可预览与纠偏。计划可能过时，重规划必须遵守原授权。 | 跨来源查证岗位要求或项目事实。保存计划版本和已完成步骤，新增资料或权限由用户决定。 |
| 审查后自主纠偏 | 模型从失败证据判断下一项是换来源、补问、缩小范围还是交付部分结果 | 更适合反馈类型多、需要改变方法的任务。需要一条清楚的停止线。 | 岗位没写差旅时，允许查官网或提出问题。固定地重试 JSON、每次调用同一修复函数，则属于 Workflow。 |
| 多 Agent 管理者 | 一个主 Agent 根据情况调用专项 Agent，并负责汇总和交付 | 适合确有多个专业范围或独立权限的复杂任务。增加调用成本、上下文同步和冲突合并开销。 | 可用于确有必要的专项调查。常规岗位分析先用单 Agent。 |
| 多 Agent 交接 | 一个 Agent 将当前任务交给专项 Agent 继续主导，传递精简且有授权的上下文 | 适合不同阶段确实需要不同工具、权限和负责方。要明确范围、归还条件与最终产物归属。 | 将来有独立运行的外部 Agent 时采用。现有招聘窗口人工接管是人接手界面操作。 |

工具循环和计划重规划是求解策略，管理者和交接是组织方式，可以叠加。即便有多个模型角色，固定由程序安排发言、交叉评审和最后裁决，外层仍是 Workflow。只有动态挑选和委派工具或专项 Agent 的部分才交给模型控制。 [ReAct 原论文](https://arxiv.org/abs/2210.03629) · [LangChain Plan-and-Execute](https://www.langchain.com/blog/planning-agents) · [OpenAI Agents SDK 编排](https://openai.github.io/openai-agents-python/multi_agent/)

## BetterMe 当前实现和适合的选择

Agent Host 的任务 API 统一管理创建、启动、继续、收据和运行记录。按任务种类分发执行器。判断应下钻到实际分支。当前旧 Career LangGraph 入口保留历史检查点访问，现行执行已迁到 AgentTaskKernel。本文按 BetterMe 自己掌控的执行层分类。Antigravity 等被选作某个任务的推理底座时，BetterMe 的步骤依然按该任务的执行器推进，供应商内部的工具行为另看它返回的执行记录。 [任务入口](../../apps/agent-host/src/tasks/http.ts#L25) · [内核分发](../../apps/agent-host/src/kernel/service.ts#L441) · [Antigravity 任务适配](../../apps/agent-host/src/tasks/runtime.ts#L166) · [历史入口](../../apps/agent-host/src/graphs/career/graph.ts#L9)

| 产品功能 | 当前源码怎样执行 | 适合的方向 |
| --- | --- | --- |
| 简历导入、导出 | 导入走文件分支、抽取/OCR/可选 AI 解析和人工确认。导出走排版及文件逻辑。 [导入](../../apps/web/src/components/ResumeImportModal.tsx#L164) · [导出](../../apps/web/src/lib/use-resume-document-controller.ts#L455) | **Workflow/业务命令。** 保持原稿、文件、版本和渲染可复核，只有抽取和语言理解环节需要模型。 |
| 简历双语翻译 | 固定选择待译字段、构造模型请求、解析候选并检查来源版本，用户应用。 [翻译](../../apps/web/src/components/ResumeTranslationDialog.tsx#L70) | **带模型的 Workflow。** 由程序锁槽位和版本。遇到术语不确定时给可编辑建议。 |
| 岗位定制，文本模式 | 同一 `resume_tailor` 入口默认选择基础文本模式。启用 `text_v1` 后，先模型建议选材，等用户确认，再产出供审核的草稿。 [界面默认](../../apps/web/src/components/CareerTaskPanel.tsx#L195) · [模式入口](../../apps/web/src/components/CareerTaskPanel.tsx#L350) · [文本工作流](../../apps/agent-host/src/kernel/career-tailor-executor.ts#L328) | **Workflow 优先。** JD、简历和材料已齐全时用这条。适合资源有限、任务明确或想精确控制改哪几段。 |
| 岗位定制，Agent 模式 | 另一条 `resume_tailor` 路径运行结构化决策循环。模型可以请求授权工具、问用户、生成草稿，Host 做预算、证据重核和待审保存。 [决策循环](../../apps/agent-host/src/kernel/career-tailor-executor.ts#L417) · [提问或提稿](../../apps/agent-host/src/kernel/career-tailor-executor.ts#L447) | **保留受限 Agent。** 资料分散、缺少本人贡献证据或不知道从哪个项目找时启用。产物进入同一工作台审阅。 |
| 项目理解与项目取证 | 模型可在授权范围内决定读哪些文件、片段和下一批材料，也可总结、提出问题。Host 保留证据和确认环节。 [项目入口](../../apps/web/src/components/ProjectUnderstandingPanel.tsx#L291) · [模型决定阅读和回复](../../apps/agent-host/src/kernel/project-executor.ts#L305) | **继续用 Agent 做调查。** 明确来源比较和项目边界，确认共识、记录版本和升级个人事实继续走业务流程。 |
| JD 匹配 | 抽取 JD 要求并固定交付契约。模型可分页读获准证据或交匹配提案，Host 检查覆盖、引用和事实范围。 [匹配契约](../../apps/agent-host/src/kernel/jd-match.ts#L39) · [证据读取循环](../../apps/agent-host/src/kernel/paged-decision-executor.ts#L114) | **Workflow 加局部 Agent。** 已知 JD 要求和最终审阅固定，证据分散时允许模型有限翻页，证据缺口保持未知。 |
| 模拟面试、职业建议、经历润色 | 面试根据上一答追问，并可选读授权证据页。Host 设阶段，用户结束后进入评估。职业建议、JD OCR、Studio 单项分析是受限模型任务。经历润色按对话回合给出候选。 [面试阶段](../../apps/agent-host/src/kernel/mock-interview.ts#L31) · [任务定义](../../apps/agent-host/src/kernel/task-kind-descriptors.ts#L369) · [经历润色](../../apps/agent-host/src/kernel/conversation-executor.ts#L185) | **以 Workflow 管阶段。** 让模型负责提问和解释。需自主查资料或修改调查计划时增加对应能力，练习和真实经历按各自来源存证。 |
| 对话寻岗、临时比较 | 用规则与可选模型把聊天语句变成可编辑条件，查找官网岗位和逐条复核由固定流程执行。临时比较用模型生成候选函数，QuickJS 执行并校验引用。 [条件解析](../../apps/web/src/lib/job-search-intent.ts#L299) · [搜索与复核](../../apps/web/src/components/JobSearchConversation.tsx#L280) · [临时比较](../../apps/agent-host/src/job-search/comparison.ts#L81) | **Workflow 为默认。** 对于“可能长期出差吗”这类条件，可在单个岗位上追加一次受限证据调查。已确认的薪资、地点和硬性筛选继续由规则处理。 |
| Atlas、招聘采集和持续寻岗 | 按来源和输入执行采集，带状态、增量检查和重试。后台按照 SQLite 中到期的任务与保存的条件调度。手机采集有局部视觉恢复。 [Atlas 主流程](../../apps/web/src/components/atlas/harvest-pipeline.ts#L751) · [周期调度](../../apps/job-service/src/background-job-watch.ts#L583) · [手机端视觉恢复](../../apps/agent-host/src/phone-use/fsm-runner.ts#L451) | **保留定时和事件驱动的 Workflow。** 对页面变化或多来源矛盾做可选调查。来源账号和状态由本机能力与人工接管控制。 |
| 自由聊天与 Agent 侧栏 | BetterMe 的 `free_chat` 每个用户回合生成一个回复，允许有界格式修复和建议卡。Host 侧回合不会因此执行职业工具或采纳。 [回复解析](../../apps/agent-host/src/kernel/conversation-executor.ts#L180) · [回合收口](../../apps/agent-host/src/kernel/conversation-executor.ts#L280) | **按意图进入对应能力。** 普通提问继续直接回答，明确操作进入业务命令或已知 Workflow，开放调查进入独立 Agent 任务。 |
| 职业评审委员会 | 外层由代码安排固定角色、交叉轮次与裁决。角色内可依据材料选择分页读证据。 [角色内取证](../../packages/core/src/career-intelligence/committee.ts#L109) · [外层调度](../../packages/core/src/career-intelligence/committee.ts#L179) | **固定多角色 Workflow + 有界 Agent 节点。** 使用独立证据和规则做结论依据，多个角色同意只是审阅信号。 |
| Autopilot、沙箱 | Autopilot 画布的自动演绎是步骤预览。预设微应用有独立的构建和用户授权入口。沙箱编程自动运行根据检查结果有限迭代。 [画布按钮](../../apps/web/src/components/AutopilotStudioWorkspace.tsx#L423) · [微应用处理](../../apps/web/src/components/autopilot/useAutopilotStudioState.ts#L215) · [沙箱循环](../../apps/agent-host/src/sandbox/coding-auto.ts#L65) | **已知工序做可执行 Workflow。** 将来支持可编辑 DAG 时，每个节点明确输入输出，可选挂调查 Agent，流程执行、失败处理和运行历史由编排器负责。 |
| 知识中心、记忆与 RAG | 知识中心已有来源登记、权限和移除动作。岗位和项目任务已有本地召回，根据各执行器的规则进入固定上下文或由模型选读。 [知识中心](../../apps/web/src/components/KnowledgeHubWorkspace.tsx#L101) · [岗位召回](../../apps/agent-host/src/kernel/context.ts#L13) · [项目召回](../../apps/agent-host/src/kernel/project-understanding.ts#L97) | **权限、确认、更正、撤回和索引失效用业务命令或 Workflow。** 让 Agent 按用户任务跨材料取证、发现矛盾、给出记忆更正提案。 |
| 今日中枢、生涯计划、正式写入及投递交接 | 现有规划服务按本人命令更新计划和迭代，工作台管理简历版本和事实，投递页支持本人打开官方渠道并记录结果。 [规划更新](../../apps/agent-host/src/plans/service.ts#L529) · [简历采纳](../../apps/agent-host/src/workspace/resume-adoption.ts#L52) · [投递交接](../../apps/web/src/components/DomesticDeliveryPanel.tsx#L88) | **业务命令与审批 Workflow。** Agent 提建议或备材料，用户选择目标、版本或动作。只有确认和写入成功的回执可以变更真实状态。 |

## 用一条岗位任务看清三种控制权

```mermaid
flowchart LR
    I["岗位详情 · 选定 JD 和简历"] --> C{"资料够用？"}
    C -->|够用| W["Workflow · 选材确认和逐段草稿"]
    C -->|关键证据缺失| A["Agent · 授权范围内取证或补问"]
    A -->|有带来源的证据| W
    A -->|暂无法证实| Q["待补证 · 保留已有原句"]
    W --> V["代码复核 · 版本、归属、指标、引用"]
    Q --> R["用户逐条审阅"]
    V --> R
    R --> S["工作台 · 保存独立岗位版本和回执"]
```

例如需求是“用这份简历和已经确认的两段经历，生成这条 JD 的英文版”，输入与产物完整，可以走 Workflow。需求是“看看哪些项目能证明我做过稳定性治理”，需要根据找到的文档继续读或向本人追问，调查适合 Agent。两条路径交给同一事实核验与业务采纳。在自动安排定期巡检时，由 Workflow 定时触发和更新待看收件箱。用户可以为单条疑难岗位委托一次调查。

第一阶段以工作流作为对照组，再开启取证 Agent。用相同的合成岗位和授权材料比较两条路径的引用覆盖、越权或错归属拦截、人工补证量、模型和工具调用数、审阅时长及重启恢复。知识不全时允许交付部分证据和待确认问题。能明确填充的岗位任务留在文本工作流，只有增补调查能提高有效证据或减少用户翻资料时，开放 Agent 作为选项。

相关设计包含 RAG 记忆更新、AG-UI 和浏览器隔离。 [上一份架构调研](./betterme-agent-memory-browser-architecture-2026-12-09.md)
