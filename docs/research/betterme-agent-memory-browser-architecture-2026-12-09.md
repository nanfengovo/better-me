# BetterMe Agent 的记忆、工作流与浏览器架构

调研日期 2026-12-09。依据指定文章、官方协议与 BetterMe 本地 `agent-os` 分支的源码。设计建议以岗位准备为首个验证场景。

**保留 RAG，让长期记忆和项目记忆都能检索。** 检索帮 Agent 找到过去记录和原始证据，记忆服务负责更新与失效，职业工作台负责确认事实和保存业务版本。现有 Agent Host 继续编排步骤。浏览器先延用 BetterMe 自带的本机招聘会话，给模型提供任务级操作。Autopilot 将来需要浏览器和终端共同执行时，再接独立计算环境。

## 五篇文章如何落到 BetterMe

| 文章 | 对 BetterMe 的具体启发 |
| --- | --- |
| Mem0 的 LangGraph Studio 指南 | 运行图和状态检查适合开发调试。岗位页显示当前步骤和现有产物，Autopilot 才需要完整图。LangGraph 的检查点与跨线程记忆本身也是两套职责。 [文章](https://mem0.ai/library/integrations/visual-ai-agent-debugging-langgraph-studio) · [Studio 官方文档](https://docs.langchain.com/langsmith/studio) · [持久化](https://docs.langchain.com/oss/javascript/langgraph/persistence) |
| CopilotKit 的 AG-UI 介绍 | 用连接层将后端动作投影成界面事件。先让同一个任务可在岗位页、Agent 工作区与今日中枢显示，再决定是否向外提供标准接口。 [文章](https://www.copilotkit.ai/blog/ag-ui-protocol-explained-in-60-seconds) · [AG-UI 1.0](https://docs.ag-ui.com/spec/1.0) |
| CopilotKit 的沙箱电脑 | 参考浏览器、工作目录和受控入口的组合。OpenBot 桌面版的多个 Bot 共享计算环境，各有目录和浏览器配置。BetterMe 若让不受信代码与已登录浏览器同时工作，执行隔离应覆盖进程与凭据。 [文章](https://www.copilotkit.ai/blog/give-an-ai-agent-its-own-computer) |
| AYDesign 的七种交互模式 | 岗位准备任务采用简短可调计划、实际动作流、证据差异、可暂停和可查看的记忆引用。模型的判断可用简明依据表达，证据标记由可核对的来源和验证结果驱动。 [文章](https://www.aydesign.ai/blog/ai-agent-ux-design-patterns-2026) |
| Towards AI 的八种交互模式 | 按动作风险决定确认位置，把活动历史放到按需展开的面板。失败反馈给出已完成部分、阻塞原因和可继续的位置。通过发布方的索引正文读取，原 `?sk=` 链接未直接打开。 [文章](https://pub.towardsai.net/designing-for-ai-agents-ux-patterns-713a0c926933) |

## 运行和协议各自负责什么

| 概念 | 职责 | BetterMe 的落点 |
| --- | --- | --- |
| RAG | 生成时从外部资料召回相关内容，作为模型上下文。 [原论文](https://arxiv.org/abs/2005.11401) | 从允许使用的职业证据和记忆中取回带来源的片段。保存、确认、撤回属于记忆和工作台的业务命令。 |
| 计划 | 用户看到任务的目标和可调整步骤，执行器控制步骤如何推进。 | 岗位任务预览展示选用 JD 和简历、预期产物和人工节点。固定阶段内允许预算有限的检索改写和重试。今日中枢的生涯计划仍由其领域服务维护。 [现有计划服务](../../apps/agent-host/src/plans/service.ts#L98) |
| 流程可视化 | 把计划、正在执行的动作、待确认、结果和恢复入口映射成可读状态。 | 工作台展示步骤、证据和产物，Autopilot 展示分支、并发和依赖。上层以 Host 回执确认动作完成。 |
| AG-UI | Agent 后端与用户界面的交互协议，提供步骤、工具、状态和中断事件。 [AG-UI 1.0](https://docs.ag-ui.com/spec/1.0) | 复用本地事件源。需要兼容外部前端时，用适配器发布状态快照、增量和交互信息。 |
| MCP | Host 连接工具、资源和提示等能力的协议。 [官方架构](https://modelcontextprotocol.io/docs/learn/architecture) | 已有 Career MCP 服务端和外部 MCP 客户端。Git、文档、浏览器等能力可以通过现有授权或 MCP 连接接入，Host 核对用途、数据范围和执行权限。 [服务端](../../apps/agent-host/src/career-mcp/server.ts#L25) · [客户端](../../apps/agent-host/src/career-studio/mcp-client-http.ts#L99) |
| A2A | 独立 Agent 之间通过 Agent Card 发现能力，交换消息、任务状态和产物。 [官方规范](https://a2a-protocol.org/latest/specification/) | 将来若委派给独立运行的外部 Agent，再接 A2A。BetterMe 内部的子任务复用现有任务协议，由 Host 绑定来源和预算。 |
| 沙箱 | 控制代码或浏览器进程能碰到的文件、网络、凭据和宿主能力。 | JSON 比较用现有 QuickJS，网页读取走本机招聘会话和受控操作，任意终端代码进入独立执行环境。 |

```mermaid
flowchart LR
    U["岗位详情 / 简历工作室 / 今日中枢"] -->|目标、纠偏、确认| H["Agent Host · 任务执行"]
    H -->|步骤与回执| E["运行账本与事件投影"]
    E -->|状态、证据与待确认项| U
    H -->|按授权检索| M["长期记忆、项目记忆与证据检索"]
    W["Career Workspace · 证据与业务版本"] -->|版本化来源| M
    H -->|带证据的候选| P["待审提案"]
    P -->|用户确认、版本校验| W
    H -->|限定操作| B["招聘浏览器 / 沙箱"]
    B -->|归属明确的快照或产物| H
```

## 记忆如何保存、更新和参与生成

| 数据 | 归属和例子 | 使用方式 |
| --- | --- | --- |
| 工作上下文 | 当前任务的 JD 版本、简历版本、授权、已完成步骤 | 按 ID 和版本直接读取，带入任务检查点。 |
| 长期记忆 | 本人确认的职位、城市、差旅等偏好，以及有来源的跨项目复盘 | 当前偏好按类型直接查。访谈、复盘等长内容按需检索。 |
| 项目记忆 | 用户经历项目的周报、复盘、决策及材料，或一次求职机会的准备记录 | 明确绑定经历项目或求职机会的范围，跨项目使用由任务授权。 |
| 职业事实 | 工作台拥有的经历、指标、职责、真实投递及面试结果 | 优先引用经确认的记录及原文。模型抽取、面试演练、招聘网页和检索摘要保留各自来源属性。 [领域约定](../../CONTEXT.md#L9) |
| 执行历史 | 工具调用、恢复点、所用版本和处理结果 | 供审计和恢复。索引与日志按用途保留，在查看或再次使用时校验当前授权。 |

**写入开始于明确来源。** 对话、周报或面试记录先生成含来源、范围和类型的候选，模型可建议新增、更正或合并。提交由应用核对身份、目标记录及版本。同一段来源重复导入可按来源 ID、内容哈希和操作 ID 去重，语义相似用于提示可能重复。用户明确说“以后默认接受混合办公”时，按显式指令在偏好服务保存版本和回执。“这个岗位我可以通勤一小时”只影响该机会的准备与筛选。

**更正建立新版本，撤回立即阻止复用。** 保存来源版本、记录时间及能确认的生效时间。以合成样例为例，11 月面试里提过的目标薪资用于复盘当时的决定，12 月本人更新的薪资用于当前筛选。一周有效的特殊安排以到期时间表达。被替代的内容可在有授权的审计视图里查看。撤回后，搜索、上下文、待审提案和继续任务都重新校验引用。用户选择删除时同步失效搜索索引、嵌入和派生摘要，已导出的副本按其自身位置处理。项目范围的记忆可复用现有来源版本和撤权逻辑，在知识与取证中心显示来源与使用记录。 [Mem0 写入与检索](https://docs.mem0.ai/core-concepts/how-it-works) · [项目撤权](../../apps/agent-host/src/kernel/project-lifecycle-mutations.ts#L193) · [知识与取证中心](../../apps/web/src/components/KnowledgeHubWorkspace.tsx#L80)

**先限定可查的资料，再做排名。** 依据用户、资料归属、任务用途、版本和当前授权筛选候选。职位条件、当前薪资、指定证据 ID 等确定值可直接查询；周报和复盘复用本地双语召回。返回的片段保留来源 ID、版本与原文定位，生成和采纳都核对仍可用。改写阶段按段落只加载相关 JD 和经过筛选的原文。索引异步更新时，以权威记录判断是否可用，避免过期索引把失效记录送回模型。涉及云模型或嵌入接口时，按用户已选处理方式发送必要片段，本地模式使用本地检索和本地推理。

**让大资料按需加载。** 长访谈、Git 日志和复盘原档可留在用户授权的本地文件或资料库。SQLite 保存来源标识、版本、哈希、提取状态及可检索片段。活跃任务只加载版本指针和当前步骤需要的片段；归档材料按需回读定位。词法和向量索引都应能从仍获授权的来源重建。先用同一套产品权限与来源模型组织数据，按实测体量决定是否拆分索引文件。

**先测现有双语召回，再决定向量依赖。** 岗位上下文、JD 匹配、项目理解已调用 `rankEvidence`，默认是本地双语 TF-IDF 路径。代码已有 SQLite FTS5、特征哈希向量和 RRF 的索引模块，本次源码搜索只看到该持久索引被测试引用。可先以典型双语查询测试召回、旧记录污染、尾延迟和断网使用，再判断是否加本地神经嵌入。中文短词和 C++、C#、.NET 等术语需单测，FTS5 内置 trigram 对少于三个 Unicode 字符的全文子串无匹配，`sqlite-vec` 官方仍标注 pre-v1。 [默认检索策略](../../apps/agent-host/src/kernel/evidence-retrieval.ts#L7) · [岗位上下文](../../apps/agent-host/src/kernel/context.ts#L13) · [项目检索](../../apps/agent-host/src/kernel/project-understanding.ts#L97) · [持久索引模块](../../apps/agent-host/src/kernel/hybrid-vector-index.ts#L143) · [SQLite FTS5](https://www.sqlite.org/fts5.html#the_trigram_tokenizer) · [sqlite-vec](https://github.com/asg017/sqlite-vec)

## 岗位任务如何执行、恢复和审阅

1. **冻结输入。** 绑定具体 JD 和简历版本、所选运行方式及资料许可。用户在执行中更改目标或资料时，保存新的计划版本，从受影响步骤继续，历史产物仍带原输入版本。
2. **匹配和改写。** 让模型在有限候选中选 JD 要求和原文引用，逐段生成带证据的提案。数值守卫检查单位、范围、比较方向、时间、项目和原句位置。即使两处都写着 `12,000 QPS`，压测峰值和线上稳定吞吐也要进入不同的事实判断。职责归属和因果升级同样需要复核，例如把“参与”写成“主导”。遇到含义不清、结构不合法或证据不足时保留原句、等待补证或交人工审阅。代码守卫能阻断定义清楚的错误，事实含义最终由证据及审阅约束。 [现有核验设计](../adr/0004-frontier-engines-r01-to-r08-architecture.md#decision)
3. **暂存并采纳。** 复用现有审阅提案、业务收据和简历版本。默认采纳到新建的岗位简历版本。将候选升级为长期履历事实是可单独确认的动作，由工作台在提交时核对原始版本、授权和幂等键。 [岗位版另存](../../apps/web/src/lib/use-career-task-bridge.ts#L239) · [现有采纳入口](../../apps/agent-host/src/workspace/resume-adoption.ts#L52) · [证据提案](../../apps/agent-host/src/workspace/evidence-proposals.ts#L9)
4. **记录已提交的步骤。** 当前 Host 已有 SQLite 任务账、领域检查点和领域事件，执行 SSE 另有有限的内存缓冲。优先在既有持久边界上给可恢复步骤绑定输入指纹、结果引用、运行代次和单调序号，把摘要和检查点一并提交，再通知 UI。高频临时流可批量发送，重连缺失状态时从已提交投影补齐。每步存多少内容、恢复速度及 SQLite 开销需要实测。 [任务日志](../../apps/agent-host/src/kernel/task-journal-store.ts#L130) · [持久任务事件游标](../../apps/agent-host/src/kernel/service.ts#L337) · [SSE 执行流](../../apps/agent-host/src/tasks/execution-stream.ts#L390)

界面里的**查看过去、继续执行、从旧步骤重跑、撤销已采纳版本**对应四个操作。查看过去只读事件。继续执行读取检查点并复核授权与版本。重跑产生新分支，可能再次调模型。撤销走工作台版本恢复或补偿命令。若崩溃发生在发出外部动作之后、保存回执之前，先记为“结果待核实”，凭外部回执或本人确认收尾。以提交前的持久状态判断恢复进度。 [现有中断恢复入口](../../apps/agent-host/src/kernel/task-run-lifecycle.ts#L70) · [LangGraph 时间旅行](https://docs.langchain.com/oss/javascript/langgraph/use-time-travel)

对外的 AG-UI 1.0 适配器可以将步骤和可见状态投影为 `STEP_STARTED`、`STATE_SNAPSHOT`、`STATE_DELTA`，按规范发布 `TOOL_CALL_START`、`TOOL_CALL_ARGS`、`TOOL_CALL_END`、`TOOL_CALL_RESULT`。工具结果到达后再显示执行结果。需要输入时用 `RUN_FINISHED` 的 interrupt outcome，下一次请求带 `resume`，由 Host 关联同一业务任务及待处理决定。检查点、事务、幂等和审批范围继续由 BetterMe 管。日志默认保存引用和回执，诊断导出脱敏并展示内容。 [AG-UI 1.0 事件模式](https://docs.ag-ui.com/spec/1.0/basic/patterns) · [Schema](https://docs.ag-ui.com/spec/1.0/schema)

### 工作台界面

- **运行条**呈现当前动作、已完成步骤与停止或继续。步骤总数已知时用“已核对 4/7”，浏览器等待登录时直接显示“请在招聘窗口登录”。只有复杂或可调整的任务需要完整计划预览。
- **差异审阅**按条显示原句、建议、证据状态和采纳动作。“待补证”以文字和颜色呈现。悬停预览 JD 或经历引用，点击与键盘焦点同样可定位，显式选择才滚动。记录“本次使用”或“更新长期偏好”的选择。整张卡片就绪时出现，遵循减少动态效果设置。动作得到业务回执后再更新卡片状态。
- **审计抽屉**按需显示步骤、授权来源、版本、失败原因、重跑与恢复入口。普通工作台以列表处理连续操作，自定义 DAG 放在 Autopilot。现有执行可视化和 CareerTaskPanel 可用作接入点。 [执行可视化](../../apps/web/src/components/agent-visualizer/AgentExecutionVisualizer.tsx) · [岗位任务审阅](../../apps/web/src/components/CareerTaskPanel.tsx) · [既有产品交互调研](./betterme-agent-interaction-study-2026-12-08.md)

## Agent 浏览器和独立计算环境

| 选择 | 适用范围 |
| --- | --- |
| **BetterMe 本机 Electron 招聘浏览器** | 首选。已有按身份与平台分隔的持久会话、隔离 WebContentsView 和快照。由用户登录，Host 提供打开官方岗位、读取 JD 快照、请求人工接管等有限能力。已支持来源优先复用现有适配器。 [现有浏览器](../../apps/desktop/src/main/recruitment-browser.ts#L201) · [Electron 会话隔离](https://www.electronjs.org/docs/latest/api/session#sessionfrompartitionpartition-options) |
| **Playwright / Microsoft Playwright MCP / Vercel agent-browser** | Playwright 适合受控的固定读取流程与回归。后两者提供元素引用和紧凑的页面观察，适合开发验证及专家接口。Vercel 是浏览器自动化 CLI，MCP 是连接方式。生产调用范围由 Host 和实际隔离层约束。浏览器使用专用 profile，Playwright 官方也明确警告自动化应使用独立目录。 [Playwright](https://playwright.dev/docs/api/class-browsertype#browser-type-launch-persistent-context) · [Playwright MCP](https://github.com/microsoft/playwright-mcp#security) · [agent-browser](https://agent-browser.dev/sessions) |
| **Stagehand / Browser Use** | 更适合页面结构变化，需要模型帮助识别目标的试验。可优先评估受控的结构化提取，将每次模型读取及允许的页面数据计入预算。 [Stagehand](https://www.stagehand.dev/blog/what-is-stagehand) · [Browser Use](https://github.com/browser-use/browser-use) |
| **Lightpanda** | 评估大批量公开页面读取时可做兼容性样本。独立的 headless 引擎在 Web API 和布局行为上有取舍，招聘账号和需要可视接管的路径继续用完整浏览器。 [架构文档](https://lightpanda.io/docs/core-concepts/architecture-overview) |
| **Browserbase / Steel** | 需要托管浏览器与人工接管界面时可选。Steel 还提供自托管方式。采用托管配置时，浏览器会话数据进入所选服务的边界。 [Browserbase Live View](https://docs.browserbase.com/platform/browser/observability/session-live-view) · [Steel 人工接管](https://steel.dev/docs/observability/hand-control-to-a-human) · [Steel 自托管](https://steel.dev/docs/self-hosting/steel-browser) |
| **本机 Linux VM / E2B** | 需要浏览器加终端时用独立计算环境。本机优先评估可销毁的 Linux VM，Mac 上可用 Apple Virtualization 或 Podman Machine 做实验。托管环境可评估 E2B 的桌面集成与网络策略，按任务明确允许外发的内容。 [Apple Virtualization](https://developer.apple.com/documentation/virtualization/virtualize-linux-on-a-mac) · [Podman Machine](https://docs.podman.io/en/latest/markdown/podman-machine.1.html) · [E2B 网络](https://docs.e2b.dev/network/internet-access) · [E2B 集成](https://e2b.dev/integrations) |

浏览器只返回任务需要的可见文字和字段，包括原始 URL、采集时间、岗位标识和快照版本。页面内容始终按外部资料处理。Agent 工具应选择固定业务操作和解析器，脚本继续由可信运行时提供。Host 校验导航目标、重定向、工具参数和结果归属，浏览器凭据留在专用会话内。遇到登录、验证码或外部提交时交给用户接管，接管期间暂停自动操作，恢复前重新获取页面与状态。V1 以读取和准备材料为范围。各招聘源能否稳定读取、保留会话或被平台允许，均需分别核验。 [快照入口](../../apps/desktop/src/main/recruitment-browser.ts#L348) · [现有接管入口](../../apps/desktop/src/main/recruitment-browser.ts#L396)

隔离按任务需要选三层。**QuickJS/WASM** 处理已给定输入的岗位比较等有界计算。**专用 Chromium 会话**隔离网页和会话数据，宿主继续负责限制可执行的操作。**独立 VM 或经验证的 OS 沙箱**运行不受信代码，只读取任务需要的输入，使用专用临时工作目录，限制网络和资源，经审阅导出产物。Agent 的终端与已登录招聘浏览器避免共享凭据读取能力。现有 `runs/sandbox.ts` 提供 OS 工具运行配置与进程降级，启用通用执行前需明确在平台不支持时如何停止。 [QuickJS](../../apps/agent-host/src/capabilities/sandbox.ts#L12) · [现有 OS 执行配置](../../apps/agent-host/src/runs/sandbox.ts#L137)

## 建议的第一条验收路径

先以合成岗位贯通“读 JD → 检索本人的授权证据与当前偏好 → 生成逐条提案 → 保存独立岗位版本”。沿用现有 Host、领域对象、前端入口和本机浏览器。使用以下场景验收后再扩到通用浏览器能力和记忆规模。

1. 两份经历出现相同数字，但一个是压测峰值，一个是生产指标。提案只能引用任务指定项目里的对应指标，跨项目、职责升级和缺失引用都进入待证。
2. 记录长期偏好、项目例外和一次更正。当前筛选使用新有效版本，授权的历史视图能解释当时用了什么。撤回证据后已生成、未采纳的提案禁止按旧引用提交。
3. 在快照保存后、生成中和采纳提交后分别模拟重启。已提交的结果可继续审阅，重复采纳只产生同一业务收据。外部状态不明时给出核实入口。
4. 以同一组任务验证本地小模型与用户明确选择的 BYOK 模型。记录检索召回、引用正确率、有效提案率、错误拦截与恢复表现，模型格式或质量不合格时保留手动审阅路径。
5. 用模拟招聘页面验证快照、授权范围和用户接管。切换账号或收回授权时，旧快照及权限不得被下一任务沿用。

本次依据公开资料和当前源码完成设计调研。模型表现、包内 VM 可用性、真实招聘平台适配和指标尚待运行验证。
