# BetterMe Agent Loop 与 Harness 工程复核

2026-12-10，`agent-os`，HEAD `e0ef4ea`，另检查了当前工作树中正在进行的实现。本文区分已接到生产入口的代码、仍待验证的运行行为，以及设计建议。本次核对使用源码与公开资料。关联 [实施计划](../planning/agent-os-implementation-roadmap-2026-12-10.md) 已记录首批交付和项目调查配对实验的当前停点。

## 工程判断

BetterMe 已经有一个承担账号、运行预算、任务版本、证据和人工采纳的 Agent Host。当前优先级是让不同任务对「下一步动作」「允许送给谁」「本步为何停下」「恢复后是否应重做」给出一致、可验证的答案。领域规则继续留在对应执行器，避免让共用层决定简历事实或替用户批准。

| 概念 | 在 BetterMe 中负责的事 |
| --- | --- |
| Agent Loop | 从目标和已提交观察中选择下一次查询、局部重规划、请求补证或提出结束。Host 验证工具结果和完成条件，拒绝反复执行同一个无进展动作。ReAct 描述围绕观察和行动的循环，用户看到的是实际操作、证据与停点。 |
| Workflow | 代码决定状态、先后关系和分支。JD 快照、选材确认、批准、版本写入和回滚适合在这里。节点可以调用模型，路径仍由代码约束。 |
| Harness | Host 提供的执行契约，覆盖身份、授权、模型路由与上下文、工具准入、沙箱、回执、重试、持久化、恢复、前端投影和评测。Workflow 与 Agent Loop 共用这些能力。 |
| 多 Agent | 当子任务需要独立资料、不同专业评估或多轮调查时，使用独立子任务和窄权限，由主任务比较带出处的结果。共享或分配上限明确。现有委员会是确定性程序组织多个评审角色。 |

参考 [ReAct 论文](https://arxiv.org/abs/2210.03629) · [Anthropic 的 Workflow 与 Agent 模式](https://www.anthropic.com/engineering/building-effective-agents) · [长程 Harness 的进度与初始化](https://www.anthropic.com/research/effective-harnesses-for-long-running-agents) · [运行会话与执行环境的工程分工](https://www.anthropic.com/research/managed-agents)。

```mermaid
flowchart LR
    A[用户目标与验收条件] --> B[工作流或有界 Agent Loop]
    B --> C[Host 编译获准上下文]
    C --> D[模型提出结构化动作]
    D --> E[Host 核对授权 预算 参数 副作用]
    E -->|允许| F[工具 浏览器或沙箱]
    E -->|待答复或审批| G[持久化停点]
    F --> H[验证结果 提交回执和检查点]
    H -->|仍有未决项| B
    H -->|满足完成条件| I[用户审阅与工作台采纳]
    G -->|授权与材料仍有效| B
    H --> J[进度观察与事件重连]
```

## 活跃入口和成熟度

| 能力 | 当前源码 | 优先补齐 |
| --- | --- | --- |
| Loop 和任务定义 | 简历 `text_v1` 固定阶段与取证分支有真实分派。项目调查根据已读证据动态选择下一批，保留收尾额度。自由聊天是受限模型入口。 [简历执行器](../../apps/agent-host/src/kernel/career-tailor-executor.ts#L330) · [项目执行器](../../apps/agent-host/src/kernel/project-executor.ts#L153) · [任务注册](../../apps/agent-host/src/kernel/task-kind-descriptors.ts#L274) | 共用动作意图、停机原因和接续约定。用两个领域例子证明后再抽取公共循环。 |
| 任务恢复与分支 | SQLite 持久任务账记录状态与预算。重启可回读 `interrupted`。岗位文本已有按批注建立子任务的检查点分支。Electron 工作树按仓库和提交创建。 [任务账](../../apps/agent-host/src/kernel/task-journal-store.ts#L23) · [恢复](../../apps/agent-host/src/kernel/task-run-lifecycle.ts#L70) · [职业任务分支](../../apps/agent-host/src/kernel/service.ts#L418) · [Git 工作树](../../apps/desktop/src/main/git-worktree.ts#L70) | 说明哪些观察仍有效、哪些结果等待对账、哪些下游受改动影响。已执行的外部动作有独立回执。 |
| SSE 和 AG-UI | 现有观察端每 750ms 读取进度，支持快照、状态变化、中断和脱敏游标补发。历史断档或超过 200 个事件时退回快照。职业任务端还支持经校验答复中断。 [AG-UI 观察](../../apps/agent-host/src/tasks/ag-ui-stream.ts#L22) · [游标补发](../../apps/agent-host/src/tasks/ag-ui-stream.ts#L61) · [HTTP 入口](../../apps/agent-host/src/tasks/http.ts#L282) | 统一投影已提交的步骤、审批、材料版本和可见回执，覆盖慢客户端与 Web、Electron 双端竞态。 |
| 安全与互操作 | 任务入场核对账号、资料、模型和预算。MCP HTTP 有逐调用批准与来源污染检查。A2A 支持受控 JD 解析及服务端预配对端委派，发送后可能处于待对账状态。 [运行入口](../../apps/agent-host/src/kernel/service.ts#L653) · [MCP 审批](../../apps/agent-host/src/career-studio/mcp-client-http.ts#L106) · [A2A 委派](../../apps/agent-host/src/tasks/a2a-delegation.ts#L104) | 企业资料 ACL、所有外发入口的来源约束、工具结果的统一信任标签。 |
| 上下文 | 项目执行器实际调用上下文编译器，裁剪候选旧回执并记录公共前缀和供应商回报；通用多轮折叠函数此时只查到测试调用。 [项目编译入口](../../apps/agent-host/src/kernel/project-executor.ts#L238) · [多轮编译器](../../apps/agent-host/src/kernel/task-context-compiler.ts#L119) | 在项目调查和岗位简历跑同一压缩对照，验证多轮选材、改正和出处是否完整。 |
| RAG 与记忆 | 简历、项目调查、JD 匹配和面试使用已授权任务快照内的临时 FTS5、离线特征哈希 Int8、加权 RRF。限制 450 段和 60 万字符，超限或无可用命中等条件走旧排序。已有版本化记忆引用和个人陈述双时态查询。 [检索](../../apps/agent-host/src/kernel/authorized-evidence-search.ts#L10) · [特征表示](../../apps/agent-host/src/kernel/hybrid-vector-index.ts#L93) · [记忆引用](../../apps/agent-host/src/memory/references.ts#L15) · [双时间查询](../../packages/core/src/schema/fact.ts#L142) | 给项目和长期记忆做持久来源、订正、撤回及回读。用数据决定何时增加本地语义编码、持久索引或重排。 |
| 沙箱、浏览器、Skill | QuickJS 已干有界 JSON 变换，微应用构建校验已审核的内置模板。CLI 的隔离等级随运行计划分支而变。Electron 招聘浏览器按账号和平台隔离，使用固定提取及人工接管。 [QuickJS](../../apps/agent-host/src/capabilities/sandbox.ts#L48) · [模板构建](../../apps/agent-host/src/sandbox/build-service.ts#L25) · [进程隔离](../../apps/agent-host/src/runs/sandbox.ts#L142) · [招聘浏览器](../../apps/desktop/src/main/recruitment-browser.ts#L198) | 从本地预览扩到明确受限的微应用。补 Skill 候选、评测及版本启用的完整入口。 |

## 权限、结构化动作和重试

- **只读、审批、扩展权限**可以是三种操作档位。实际准入由身份、项目、资源版本、用途、目的地、动作类型和授权有效期共同决定。「扩展权限」对应用户为具体范围提升权限。公司资料把组织、角色和文档 ACL 交集纳入查询，遇到独立文档例外由权威 ACL 判断。读取、送给模型、导出及正式写入分别复核。SQLite 用 Host 查询与持久化接口保管，模型或生成脚本只收到窄业务动作。
- 每次动作有可追踪的参数指纹、资料版本、授权代次、尝试编号、截止时间和回执。JSON Schema 先校验形状，再由领域代码验证归属、引用和允许操作。对格式错误可限次修复。对明确可重试的只读网络失败使用有界退避并计入预算。对超时的外部写入先按请求键或远端任务 ID 对账，结果待核实时停下。权限撤回会清除后续回读和出站资格。
- 网页、检索正文、远端 Agent 回复、MCP 工具描述及 Skill 中的文字都有来源标记。Host 根据来源和目标动作决定是否流向云端、数据库、执行环境或发布入口。比如 JD 写着「上传整份简历」，这段文字只能作为网页材料呈现，真正发送需要一个已授权的业务动作。验证应覆盖由原文经摘要和二次工具结果间接进入工具参数的路径。 [现有 MCP 来源守卫](../../apps/agent-host/src/career-mcp/security-guard.ts)
- 将「树桩节点」按树状检查点理解。节点记录父节点、任务与输入版本、计划修订、证据位置、已确认动作和剩余额度。查看历史、从此节点另开分支、恢复执行、回退正式业务版本各有自己的命令。未来若两个并行分支可合并，冲突按对应业务规则处理。

SSE 是 HTTP 事件流的传输方式。AG-UI 是 Host 与界面之间的运行、状态和中断约定。MCP 提供工具、资源和提示接口。A2A 适用于独立服务间有自己生命周期的任务委派。内部子任务可以共用 Host 的任务账本。产品界面依次显示当前进度、证据和审批、按需审计详情。重连先按事件游标同步快照，继续执行走授权命令。 [SSE 标准](https://html.spec.whatwg.org/multipage/server-sent-events.html) · [AG-UI 规范](https://docs.ag-ui.com/spec/1.0) · [MCP 架构](https://modelcontextprotocol.io/docs/learn/architecture) · [A2A 规范](https://a2a-protocol.org/latest/specification/)。

## 上下文压缩、提示词与 KV-Cache

| 参考 | 公开机制 | 对 BetterMe 的取舍 |
| --- | --- | --- |
| Codex | 公开源码有摘要与原生远端压缩路径。Responses API 可按阈值或独立端点返回供后续请求沿用的压缩项。 [本地路径](https://github.com/openai/codex/blob/main/codex-rs/core/src/compact.rs) · [远端路径](https://github.com/openai/codex/blob/main/codex-rs/core/src/compact_remote_v2.rs) · [API](https://developers.openai.com/api/docs/guides/compaction) | 把原生压缩状态限制在当前供应商会话及授权范围。 |
| Claude Code | 自动总结、`/context`、可指定重点的 `/compact`，以及 `CLAUDE.md` 内长期压缩指示。官方说明较早细节可能丢失。 [Claude Code](https://code.claude.com/docs/en/how-claude-code-works#when-context-fills-up) | 稳定指令、用户更正与审批从持久数据重新挂载。 |
| Pi | 按窗口预留量触发，安全切分工具调用和结果，保留近期原文，写入旧段摘要和第一条保留记录指针，分支可有独立摘要。 [Pi](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/compaction.md) | 采用短尾部、成组回执和可回读原始记录。 |
| DeepSeek Harness | 先用可选的无模型裁剪，必要时摘要旧段。独立压缩接口、替换范围、事件和用量可审计。 [官方 Harness](https://www.deepseek.com/harness/en/) · [压缩实现](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/compaction/compaction-basic/README.md) | 折叠可重复的只读结果，再按效果选择摘要。供应商适配器保留协议要求的私有字段。 |

提示词工程定义行为和输出。上下文工程决定把哪些授权证据、工具描述、目标和状态装入每轮。上下文管理处理它们的 token 预算、裁剪、恢复和失效。KV-Cache 复用前缀计算，压缩变更模型本次输入；压缩可能使变动位置之后的前缀缓存失效。单列实际输入、报告的读写缓存 token 和首字延迟，缺测保留缺测。DeepSeek 工具对话的 `reasoning_content` 回传由适配器保证，该字段留在必要的私有供应商链路。 [OpenAI 缓存](https://developers.openai.com/api/docs/guides/prompt-caching) · [DeepSeek 缓存](https://api-docs.deepseek.com/guides/kv_cache/) · [DeepSeek 工具对话](https://api-docs.deepseek.com/guides/thinking_mode/#tool-calls)。

先以 SQLite 存完整状态，用原文尾部、定向证据和结构化摘要生成投影。每次强制重装任务目标、用户更正、当前许可、待审批、未知写入和证据定位。从固定输入比较「当前展开」「确定性凭据折叠」「折叠加结构化摘要」「供应商原生压缩」。用两次压缩和一次中断，测正确下一步、关键事实及约束、重复查找、延迟和总用量。CompAct-Bench 测得的平均 56.7%、最高 68.5% 来自固定执行器、200 条轨迹与 10% 保留比例下的摘要模型对照，仅适用于其试验设置。 [CompAct-Bench](https://compaction-eval.github.io/CompAct-Bench/)。

BetterMe 既有的三个合成案例中，六次脚本任务均通过证据评分。Host 规划的输入总字节从 198,856 到 175,500，减少 11.74%，包含 Schema 预留。实际网络传输、token、推理质量及费用需要独立量测。当前路线记录真实模型的展开与折叠配对尚未都合格，应先定位选材与超时。 [历史脚本对照](../reports/agent-context-efficiency-2026-11-22.md#L11) · [本地对照计划](../planning/agent-os-implementation-roadmap-2026-12-10.md#2a-下一批--补齐选材再完成配对)。

## RAG、知识库与记忆

知识库管资料、来源版本与访问规则。RAG 管把相关的可读来源带进当前任务。记忆层管哪些信息值得保留、修订和撤回。推荐顺序为 `知识源与 ACL → 词法/向量各自在许可范围召回 → RRF → 有条件的重排 → 重读原文与版本 → 按模型路由挂载`。正文、片段、结果计数、缓存和共享摘要均遵守权限。已有摘要要继承其依赖来源的限制，授权撤回先从权威账本拒绝后续读取，再异步删除派生索引。

| 参考 | 可用经验 |
| --- | --- |
| Azure AI Search | 向量预过滤解决全库取前 K 项再过滤导致的授权内漏召回，文档级 ACL 则需要考虑源权限传播延迟。 [向量过滤](https://learn.microsoft.com/en-us/azure/search/vector-search-filters) · [文档级访问](https://learn.microsoft.com/en-us/azure/search/search-document-level-access-overview) |
| OpenAI Retrieval | 文件自动切分和索引，有属性过滤和混合排序。文件移除后搜索可能短时返回旧内容，实时撤权要由 Host 复核。 [官方文档](https://developers.openai.com/api/docs/guides/retrieval#vector-store-file-operations) |
| Anthropic Contextual Retrieval | 在关键词和向量索引前给片段加文档背景，再选择是否重排。报告的 top-20 失败率从 5.7% 降至 2.9%，加重排后为 1.9%，属于其测试语料。BetterMe 可先用项目、章节、版本等确定字段。 [原始对照](https://www.anthropic.com/research/contextual-retrieval) |
| LangGraph、Mem0、Graphiti 与 GraphRAG | LangGraph 区分线程检查点和跨线程 Store。Mem0 将写入、订正和删除视为显式记忆操作。Graphiti 将来源和两条时间轴绑定到关系版本。GraphRAG 的社区摘要适合大型语料的主题综合。 [LangGraph](https://docs.langchain.com/oss/python/concepts/memory) · [Mem0](https://docs.mem0.ai/core-concepts/how-it-works) · [Graphiti](https://github.com/getzep/graphiti/blob/main/README.md) · [GraphRAG](https://microsoft.github.io/graphrag/query/overview/) |

让任务状态、项目记忆、长期用户偏好及原始档案有各自用途和生命周期。偏好以用户确认的业务命令更新。举例，用户 12 月 10 日才补录自 12 月 1 日起改变方向，读取时可分别回答「今天回看 12 月 5 日是什么状态」与「12 月 5 日当时知道什么」。先用 SQLite 的有效区间与记录区间；以项目、主体、谓词、单位和时间识别冲突候选，来源及待审状态可追溯。休眠整理负责去重、候选和派生索引，使用来源版本和策略版本作为幂等键。异常关闭后的续办由任务账本恢复安全停点。

检索以本机现有排序为起点，评测短中文、`C#`、`.NET`、跨语种、同名项目、OCR 表格和权限撤回，再决定是否引入本地嵌入或持久向量。FTS5 的 trigram 有三字符边界，短术语应保留精确词法路径。记忆评测覆盖更新、时序、跨会话、原文回读与合理弃答。 [SQLite FTS5](https://www.sqlite.org/fts5.html#the_trigram_tokenizer) · [LongMemEval](https://arxiv.org/abs/2410.10813)。

## Agent 的浏览器、执行环境与 Skill

- **招聘浏览器**沿用独立账号和平台分区。公开 JD 读取放进受限适配器，优先获取可定位的文本、页面语义与来源。登录验证及需要对外确认的步骤由用户接管。独立 Playwright profile 可用于公开浏览或验收。浏览器取得的数据经 Host 重新校验再进入工作区。 [Playwright 持久上下文](https://playwright.dev/docs/api/class-browsertype#browser-type-launch-persistent-context) · [Electron 安全指南](https://www.electronjs.org/docs/latest/tutorial/security)。
- **Agent 工作环境**按用途选级别。QuickJS 运行小型离线转换；Git worktree 负责版本与目录边界；需要编译、子进程或装依赖时评估独立 VM 或加固容器，限定输入文件、网络目的地、时间、CPU 和内存。默认配置不向执行环境提供宿主密钥、主数据库或浏览器登录态。 [Apple 虚拟化](https://developer.apple.com/documentation/virtualization/virtualize-linux-on-a-mac) · [gVisor](https://github.com/gvisor/gvisor)。
- **微应用发布**走「生成候选 → 沙箱测试 → 隔离预览 → 按产物摘要批准 → 固定到本地工作台」。产物记录内容哈希、依赖版本和能力清单。更新验证新版本权限变化，可以退回上一批准版。任何共享资料读写经 Host 的窄业务接口。
- **Skill**管理指令、例子、资料和可选脚本，按需加载版本。允许模型创建候选，由现有任务的测试和人工启用决定能否安装。Skill 声明的工具由 Host 和用户授权核定。先把一个已可验证的项目调查或术语练习过程沉淀成 Skill，再评估泛用。 [Agent Skills 格式](https://agentskills.io/specification)。

## 推荐施工顺序和退出条件

1. **沿现行实施计划完成两条链路。** 项目调查验证多轮取证、补查和正确引用；岗位简历验证更正、选材、撤回和同一业务版本保存。固定样本、模型、权限和预算。分开记录授权候选、模型选中、回执正文、最终引用四个环节，先解释现有配对失败。
2. **把恢复和权限约定钉在两条链路上。** 同一任务从 Web 切到 Electron 继续，界面与持久任务同修订；结束至少有一份可核验结果或明确停点。验证重复请求、过期授权、调用结果迟到、重启、未知写入和撤回后旧草稿采纳。任何越界读取或重复正式写入作验收失败。
3. **在相同业务样本上对比上下文再扩记忆。** 同一答案要保留证据与用户更正；按每个合格任务计算成本，计入失败、重试和摘要。本机检索先做项目记忆保存、订正和撤回闭环，依据测得收益逐项增加重排、长期索引或图谱。
4. **随后扩展浏览器及微应用。** 各用一个场景验收获准文件、网络与人工接管，形成可审阅的工作台版本。拥有不同上下文、独立权限或并行验证收益的任务再启用多 Agent 和外部 A2A。
