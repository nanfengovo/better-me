# BetterMe 的 Agent Loop 与 Harness

调研于 2026-12-10，源码基线为 `agent-os` 的 `e0ef4eaa2be45e97fe8bb5174ecb4aef4e7737ea`。本文给出设计建议和验收方法。[上下文压缩专项](./betterme-agent-harness-context-2026-12-10.md)记录 Codex、Claude Code、Pi 和 DeepSeek Harness 的一手实现资料及评测边界。

**当前的断点在任务之间的运行约定。** 岗位简历改写、项目调查、官网找岗和沙箱已有各自的能力。应先让它们通过同一条运行链路表达目标、实际步骤、权限、证据、暂停原因、恢复点和结果。建议以「根据一个指定 JD，用已授权经历做一版可审阅的岗位简历」验证这套约定。它能在合成环境里覆盖决策、检索、权限撤回、重启恢复、审批和正式写入。

## 当前实现和缺口

| 能力 | 源码中已有的行为 | 需要验证或补齐的边界 |
| --- | --- | --- |
| Loop、工作流与结构化调用 | 岗位改写执行器接受结构化工具提议，并核对工具范围、预算和证据进度。JD 录入先试确定规则，部分模型执行器对输出校验失败做有界修复。 [决策循环](../../apps/agent-host/src/kernel/career-tailor-executor.ts#L423) · [工具准入](../../apps/agent-host/src/kernel/career-tailor-executor.ts#L517) · [重复与停滞守卫](../../apps/agent-host/src/kernel/career-progress-guard.ts#L31) · [结构化执行](../../apps/agent-host/src/kernel/bounded-model-executor.ts#L31) | 各入口对「有进展」、暂停、错误及恢复的约定尚未统一验证。 |
| 检查点与 AG-UI | SQLite 任务存储持久化任务身份、历史、用量和检查点。AG-UI 观察端每 750 毫秒读取任务，发快照和状态变更，包含任务修订号、事件游标和可用操作。 [任务账本](../../apps/agent-host/src/kernel/task-journal-store.ts#L23) · [AG-UI](../../apps/agent-host/src/tasks/ag-ui-stream.ts#L7) | 该观察流没有逐步和工具回执投影，也未按客户端游标补发已错过事件。中断和预算耗尽目前仍落在默认的运行结束分支，UI 须读取业务状态才能给出正确提示。补齐须考虑 Web 与 Electron 同时观察和慢客户端。 |
| 权限、工具与沙箱 | 执行生命周期核验会话租约。Code Mode 使用预先绑定的 MCP 调用。沙箱包括 QuickJS 验证与平台相关的进程隔离。明确要求断网时，OS 隔离不可用会失败。 [运行租约](../../apps/agent-host/src/kernel/task-run-lifecycle.ts#L39) · [Code Mode](../../apps/agent-host/src/capabilities/code-mode.ts#L107) · [沙箱选择](../../apps/agent-host/src/runs/sandbox.ts#L142) | 账户隔离与局部授权已存在。企业资料 ACL、统一的外发授权、分平台的隔离能力和任意应用发布仍需逐条验收。 |
| RAG 与记忆 | JD 匹配、岗位改写、项目理解和模拟面试已调用 `searchAuthorizedEvidence`。符合条件时在查询期间建立 SQLite FTS5 和确定性 Int8 向量索引，用 RRF 融合，输入太少、超过限额或无命中等场景可走备用排序。任务记忆引用支持版本和撤回，个人陈述已有双时态投影。 [检索入口](../../apps/agent-host/src/kernel/authorized-evidence-search.ts#L8) · [向量表示](../../apps/agent-host/src/kernel/hybrid-vector-index.ts#L94) · [记忆引用](../../apps/agent-host/src/memory/references.ts#L15) · [双时间投影](../../packages/core/src/schema/fact.ts#L140) | 索引接收调用方已经授权的输入。当前查询内临时索引有范围上限。向量是特征哈希，需对照真实语义嵌入评测。个人陈述的双时间查询也还没有扩展为全局图谱。 |
| 上下文与缓存 | 项目调查正式入口按批裁剪可选回执、折叠可证明重复的目录观察，同时记录 Host 输入公共前缀字节和供应方报告的缓存 token。通用候选 `compileMultiTurnTaskContext` 支持按证据哈希折叠和撤回清理，本次在生产源码中只查到它的定义。 [项目执行](../../apps/agent-host/src/kernel/project-executor.ts#L208) · [编译器](../../apps/agent-host/src/kernel/project-context-compiler.ts#L100) · [多轮编译模块](../../apps/agent-host/src/kernel/task-context-compiler.ts#L119) | 先把现有投影接到第二条正式任务，测真实长程质量和缓存读量。多个供应方如何保存、清理或重新建立会话要按各自能力处理。 |
| 浏览器、外部委派与构建 | Electron 招聘浏览器使用自己的会话分区和进程沙箱。岗位服务持久保存官网搜索、候选和导入回执。现有 A2A 职业入口覆盖受控 JD 委派窗口。Coding Lab 支持候选迭代与测试，微应用构建入口校验审阅过的模板。 [招聘浏览器](../../apps/desktop/src/main/recruitment-browser.ts#L268) · [官网任务](../../apps/job-service/src/official-job-discovery.ts#L235) · [委派适配](../../apps/agent-host/src/tasks/a2a-delegation.ts#L57) · [微应用构建](../../apps/agent-host/src/sandbox/build-service.ts#L39) | 登录态浏览、访客浏览、生成代码和正式发布分别有自己的资源与授权。外部 Agent 或沙箱的产物需要经 Host 核验后才能进入工作台。 |

## 每次迭代如何运转

**工作流持有可预演的控制流，Loop 在开放问题上选择下一步。** 以职业任务为例，冻结 JD 和简历版本、检查审批、执行采纳是确定步骤。判断哪些经历能支撑某项要求、查询不足时换什么检索词、何时需要用户补充信息，适合用有界的 ReAct 式循环处理。Loop 接收观察、提出结构化动作、验证执行结果，再由新证据决定继续或停止。模型输出 `complete` 时，领域校验仍要核对验收条件。 [ReAct 论文](https://arxiv.org/abs/2210.03629) · [Anthropic 的工作流与 Agent 模式](https://www.anthropic.com/research/building-effective-agents)

```mermaid
flowchart TD
    G[用户目标、输入版本、验收条件] --> W[确定性流程与任务状态]
    W --> C[按权限读取证据并编译上下文]
    C --> L[模型提出下一步]
    L --> P[Host 核验动作、参数、授权和预算]
    P -->|允许| X[工具、浏览器或沙箱]
    P -->|待审批或补证| Q[持久化等待状态]
    X --> V[核验结果并提交检查点与回执]
    V -->|还需处理| W
    V -->|满足验收| A[形成证据与差异提案]
    Q -->|收到答复并重新鉴权| W
    Q --> U[Web 与 Electron 的任务视图]
    V --> U
    A --> U
    A -->|用户采纳| D[业务服务按版本提交]
```

- **目标与节点。** 初始记录存 `objective`、交付条件、资料版本、预算和计划版本。我暂把「树桩节点」理解为树状或分支节点。首版用顺序状态和显式子任务。确有依赖与并行需求时，再用 DAG 表达先后。用户从旧步骤重跑时创建带父引用的新分支。从检查点继续使用同一任务，并重新解析授权和待处理动作。 [LangGraph 的持久化与时间旅行](https://docs.langchain.com/oss/javascript/langgraph/persistence)
- **工具调用。** 模型输出小而明确的输入 schema。Host 验证语义条件、工具和参数版本、目标资源、预估影响，落账后派发。工具返回结构化结果、错误码、业务回执和证据引用。结果写入前再次核对当前运行代次。结果是否推进任务以新增证据、已验证的步骤或可观察的产物判断。
- **异常与重试。** 有界等待并加抖动适用于可重试的读请求。结构校验失败走同预算的修复回合。无进展切换检索或等待用户。权限变更、版本冲突和缺证分别停在可解释的位置。外部动作超时且可能已执行时，先根据幂等键或提供方回执对账。无法确认时显示「结果待核实」，避免盲目重发。 [LangGraph 的故障恢复](https://docs.langchain.com/oss/javascript/langgraph/fault-tolerance)
- **运行事件。** 把关键事件与任务检查点按提交顺序保存。内部事件使用任务 ID、运行代次、递增序号和资源引用。UI 从快照和游标继续读取，历史被裁剪时用新快照恢复。工具结果摘要、等待原因、可采取操作和差异审阅来自业务状态。SSE 负责传输，AG-UI 负责事件和交互形状。详细诊断按权限读取脱敏回执。 [SSE 的 Last-Event-ID](https://html.spec.whatwg.org/multipage/server-sent-events.html#last-event-id) · [AG-UI 事件模式](https://docs.ag-ui.com/spec/1.0/basic/patterns)

## 权限、Skill 与执行环境

**只读、审批和完整权限适合做用户入口，实际授权由 Host 在每一次动作判断。** 只读仍须检查资料范围与处理去向。审批应绑定任务修订号、动作、参数指纹、资源版本、接收方、范围及有效期。完整权限应明确到任务和已选工作区，允许预授权的动作仍受账号 ACL、操作政策和平台能力约束。批量写入、公开发布和转交高敏资料可以保留逐次确认。读取可见资料、写草稿、保存正式事实、外发私有内容及发布分别核准。版本失效或撤权后，恢复、读回和执行都按现行权限复核。

| 边界 | 推荐做法 |
| --- | --- |
| 企业资料与数据库 | 用户组和角色管理基础访问，文档及资源另做 ACL，任务目的、动作和去向决定能否处理。身份从受信会话取得。对模型开放限范围的业务工具，例如查某个项目获准的材料。避免把数据库通用连接或 SQL 权限交给模型。 |
| 来源与提示词注入 | 网页、PDF、索引、MCP 结果、他方 Agent 输出和生成 Skill 都带来源及信任级别，仅以资料进入。保留来源标签至摘要、导出及下游调用，宿主工具、身份与网络策略负责执行约束。撤权须覆盖索引、待提交提案和下一次模型请求。 |
| Skill 与提示词 | 按需发现元数据，再加载限定版本的 `SKILL.md`、资料和脚本。Skill 可声明输入、适用范围、所需工具、版本和测试。模型创建的是可审阅的 Skill 草案，脚本在获准的沙箱测试，注册和升级由 Host 管。对本地模型可试更窄的工具列表、短示例和严格输出约束。对高能力模型保留目标、不变量和可调用工具，再用评测比较说明长度。 [Agent Skills 规范](https://agentskills.io/specification) · [Anthropic 上下文工程](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) |
| MCP 与 A2A | MCP 接工具、资源和提示，工具声明用于目录和发现，Host 决定实际准入及数据范围。A2A 向独立 Agent 传任务、状态和产物，明确对端、目的和可发字段，保存远端任务引用。返回内容按外部来源核验。 [MCP 安全实践](https://modelcontextprotocol.io/specification/latest/basic/security_best_practices) · [A2A 规范](https://a2a-protocol.org/latest/specification/) |
| Agent 浏览器 | 首选受限招聘适配器。提供结构化页面观察、来源 URL、快照版本和当前可操作元素，操作前核对当前页面与会话。公共页可用独立临时配置，涉及账户的访问由用户拥有的专用会话处理。遇到人工验证，保留待办与可恢复的上下文。 [Playwright MCP](https://github.com/microsoft/playwright-mcp) |
| Agent 的工作环境 | 小型 JSON 变换复用 QuickJS。需要终端、构建和任意代码的任务使用独立、可丢弃的 OS 环境，明确输入挂载、写入目录、网络、CPU/内存和生命周期。构建、测试、预览、署名或发布各有独立动作和回执。任意代码的沙箱与登录态浏览器及宿主密钥分开。 [E2B 沙箱生命周期](https://docs.e2b.dev/sandbox) |

## RAG 与知识库怎么做

RAG 是一次任务在生成前寻找相关资料的过程。知识库持久维护原件、版本、可见范围、索引和撤回。业务系统拥有已认定的正式事实。列举的方案可按所需能力组合起来评测。

| 参考实现 | 能看到的机制 | BetterMe 可以验证什么 |
| --- | --- | --- |
| OpenAI Retrieval / File Search | 托管文件入库、切分、嵌入与索引。文件属性过滤。关键词和语义融合，可以调 RRF 权重。 | 参考检索 API 的过滤、排序与引用返回。先用合成数据对照，本机资料仍走本地检索和明确的模型处理授权。 [Retrieval](https://developers.openai.com/api/docs/guides/retrieval) · [File Search](https://developers.openai.com/api/docs/guides/tools-file-search) |
| Azure AI Search | BM25 与向量结果分别排名后用 RRF 合并。支持按用户或组核对文档权限。索引权限同步速度取决于资料来源和传播机制。 | 每个片段保留来源与 ACL。检索服务默认应用可信身份范围，在挂载原文时对照当前权限。对撤权与重建不同步专门做回归。 [混合评分](https://learn.microsoft.com/en-us/azure/search/hybrid-search-ranking) · [文档级访问控制](https://learn.microsoft.com/en-us/azure/search/search-document-level-access-overview) |
| Qdrant | 稠密与稀疏检索可用多路预取和融合，支持 payload 分区与租户字段。分区搜索统计及物理隔离有独立配置。 | 先量化常用库规模下的 Recall@k、冷启动、P95、内存与撤回成本，只有 SQLite 基线不能满足实际指标时，再评估服务化索引。 [混合查询](https://qdrant.tech/documentation/search/hybrid-queries/) · [多租户](https://qdrant.tech/documentation/manage-data/multitenancy/) |
| Microsoft GraphRAG | 从文档构建实体关系与社区摘要。局部检索结合实体邻域和原文，Global Search 用社区报告处理整个语料的问题。 | 在跨项目、角色、技术与决策的多跳问题上对比混合检索。社区摘要派生自多份来源，要能按同一权限范围重算或失效。 [GraphRAG 查询](https://microsoft.github.io/graphrag/query/overview/) |
| Graphiti | 对持续输入的事件维护关系和时间历史，支持事实失效，结合图与文本查询。 | 借用事件、时间区间和来源边建模。职业事实的冲突由领域规则和用户确认处理，模型抽取结果先作为候选。 [Graphiti 源码与设计](https://github.com/getzep/graphiti) |

建议用现有 SQLite 制作可测的本地基线。

1. **入库。** 原件和版本独立保管，切片保留标题、原文定位、资料版本、ACL、标签和哈希。OCR 转写标明来源与跨度。资料更正或撤回时，派生向量、摘要、图投影按来源反查失效。
2. **授权和召回。** 先应用账号、资料范围、任务目的、生效时间和当前权限。指定项目、版本和事实 ID 直接查。文本保留精确术语路和双语查询，对照 FTS5、当前特征向量与本地语义嵌入。中文短词、`.NET`、`C#`、同名项目、原句数值和多语言改写独立测。SQLite 的 trigram 全文匹配存在短词限制，专名需要明确的索引或别名路径。 [SQLite FTS5](https://www.sqlite.org/fts5.html#the_trigram_tokenizer)
3. **融合与出证。** 用 RRF 融合不同排名，必要时只重排小量候选。选中证据后按 ID、版本、权限和原文位置加载，返回来源链接和有效范围。无引用支撑时请求补证或保留原文。同名事实和矛盾事实保留并列候选。重排质量用 Recall@k、MRR 及最终证据覆盖共同衡量。按最终主张是否被证据蕴含评分，同时测正确证据有没有召回。

## 记忆、双时态与上下文

运行检查点记录可恢复的状态，活跃任务记忆记录证据和决策，长期记忆保存确认过的偏好与复盘，职业事实由领域工作台持续维护。「12 月 4 日开始管理某项目，12 月 9 日才录入」在 12 月 6 日当时可知的视图里未知，在 12 月 10 日回顾 12 月 6 日时则能查到。保留 `validFrom/validTo` 和 `recordedFrom/recordedTo`，并记录来源、支持或冲突的关联。临时偏好保留范围与到期时间。冲突时按事实类别判断可信来源，需人工决定的条目标为待确认，保留旧视图供审计。现有个人陈述投影可用作第一条实现支点。 [当前投影](../../packages/core/src/schema/fact.ts#L140) · [Graphiti](https://github.com/getzep/graphiti)

**休眠期整理**可在任务结束或低负载时去重、修复索引和提出记忆更新候选。只处理仍可访问的来源，用版本比较保护用户同时修改的数据。明确确认的长期偏好经业务命令录入。来源撤回要让活跃任务在下一次挂载或恢复时重建上下文。供应方管理的会话则按能力切离旧上下文。审批记录与用户的明确承诺从确定字段重建，避免压缩摘要扩大其作用范围。Claude Code 也有空闲触发的会话压缩，可对照它与长期记忆整理的触发条件。 [Claude Code 空闲压缩设置](https://code.claude.com/docs/en/settings-reference#idlecompaction)

**压缩优先级**建议先给任务状态和关键证据预留原文空间。大工具输出存为可重读引用，保留最近几轮原文，对更早且低风险的对话做结构化摘要。缺证时再按授权取回。摘要携带未解决问题、已尝试动作及原始引用。稳定的指令和工具 schema 放在提示前缀，变化的材料放后面，并单独记录供应方实际缓存 token。KV 缓存影响预填充工作量和延迟，压缩影响模型看到的内容。发生撤权、任务范围变化或模型切换时重新编译。 [OpenAI Prompt Caching](https://developers.openai.com/api/docs/guides/prompt-caching) · [四款 Harness 压缩对照](./betterme-agent-harness-context-2026-12-10.md)

## 按一条任务推进并验收

| 顺序 | 可交付切片 | 完成证据 |
| --- | --- | --- |
| 1 | 指定 JD，挂载指定简历和获准项目材料，产出带原句定位的改写差异，人工采纳为岗位版。复用现有 Kernel、账本和工作台采纳。 | 流中真实看到检索、验证、待答复与待审。关掉 Web 后从 Electron 继续。模拟崩溃前后核对回执。重复确认只产生一个正式版本。 |
| 2 | 在同一任务接入权限感知的检索和上下文投影。 | 双账号及不同团队权限用合成语料回归。授权撤回后检查搜索、提示、来源查看、待审产物与恢复。用同模型、同快照、同预算做完整上下文、裁剪、引用折叠和摘要加召回的配对对照。 |
| 3 | 引入第二条不同任务，例如多轮项目调查，检验运行协议和证据引用的可复用性。 | 检查复用点、所需领域特例、异常归因。再根据哪些实际场景阻塞判定是否扩充技能注册、浏览器行为、独立沙箱或外部委派。 |

评测分三类。正确性记录任务通过率、证据召回率与精确率、无支持断言、权限泄漏和重复副作用。运行记录中断恢复成功率、P95、工具和模型调用量。成本记录实际输入和缓存 token、压缩调用、首字延迟和费用。授权泄漏、无依据地升级职业主张及重复不可逆动作各设零容忍的回归条件。质量和成本比较固定模型、路由、权限、快照和预算，用多次运行呈现离散程度。已有离线对照测得 11.74% 的 Host 提示字节减少，使用脚本化模型，这个数字只适用于对应项目调查的目录回执夹具。 [仓库已有上下文对照](../reports/agent-context-efficiency-2026-11-22.md)

本次按现有源码运行了 9 项相关测试，覆盖授权检索、项目上下文投影、双时态回读和 AG-UI/A2A HTTP 入口，均通过。HTTP 测试使用合成数据与模拟对端。第二条任务接入、真实模型质量、供应方缓存账单及跨端完整恢复仍待按上表验证。
