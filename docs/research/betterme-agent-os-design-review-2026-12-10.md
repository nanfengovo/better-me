# BetterMe Agent OS 补充材料的证据与设计审阅

2026-12-10。本文复核用户提供的补充材料，并补充 [架构调研](./betterme-agent-loop-harness-design-2026-12-10.md) 和 [上下文专项](./betterme-agent-harness-context-2026-12-10.md) 的实验线索。BetterMe 源码对照基线为 `e0ef4ea`。本轮为设计审阅。

**可采用的核心思路是让 Host 保存可恢复的事实和动作回执，把大输出变成受权限约束的引用，在两路召回前下推权限，再基于实际数据评测压缩和索引。** Loop 行数、Harness 代码量比例、固定 token 阈值、固定修复次数和排期都是可调整参数。首期仍适合用岗位版简历验证完整链路，把检索与来源撤回放在首期验收内。

## 上下文与缓存

| 材料中的说法 | 一手资料能确认的范围 |
| --- | --- |
| Factory 的三组跑分和 99.3% 压缩率 | 36,611 条消息来自自愿参与研究的生产工程会话。Factory 对同一前缀测试自家生产摘要与 OpenAI、Anthropic API 路径，用 GPT‑5.2 盲评探针。总分 `3.70 / 3.44 / 3.35`。Factory 比 OpenAI 整体高 `0.35` 分，事实准确度高 `0.61` 分，工件追踪仅 `2.19–2.45`。`99.3%` 是这篇研究报告给 OpenAI `/responses/compact` 路径的压缩比。实验支持评估增量合并，也支持用程序保存精确的工件索引。当前 CLI 的全程表现和用途不同的任务还需另测。 [Factory 方法与结果](https://factory.com/news/evaluating-compression) |
| Codex 远端 AES 以及用户原话始终保留 | 官方 API 确认加密的不透明 compaction item。核对到的公开资料未说明 AES 算法。CLI 同时有本地摘要和远端保留逻辑。保留哪些用户内容、是否截断及插入位置随实现和触发路径变化。`new_context` 在 `0.153.0` 的公开发布记录里是默认关闭的实验。 [API 压缩](https://developers.openai.com/api/docs/guides/compaction) · [CLI 源码](https://github.com/openai/codex/blob/0f2f1d2c848b00d98373915bbeed986f4df56438/codex-rs/core/src/compact.rs) · [发布记录](https://github.com/openai/codex/releases/tag/rust-v0.153.0) |
| Claude Code 固定三级流水线和 90%–95% 水位 | 产品文档确认自动压缩、带指令的 `/compact`、规则及记忆再加载，也列出有条件的空闲压缩。Claude Platform 另有 context editing 和 compaction 功能，不能据此推断每个 Claude Code 客户端使用统一阈值或同一个 API 实现。 [客户端上下文](https://code.claude.com/docs/en/context-window#what-survives-compaction) · [客户端空闲模式](https://code.claude.com/docs/en/settings-reference#idlecompaction) · [Platform 压缩](https://platform.claude.com/docs/en/build-with-claude/compaction) |
| Pi 的固定摘要与透明压缩 | 所查版本的缺省保留约 `20,000` token，预留 `16,384` token，可按模型覆盖。原始会话树追加 `CompactionEntry`，模型视图从摘要和近轮原文构建。`transparent-compact` 是研究者的 Pi 扩展，保留用户和助手正文，把工具输出与内部推理移出活跃视图并可回读。在论文的轻量模型探针上保真较好，研究覆盖的模型与任务有限。 [Pi 固定提交文档](https://github.com/earendil-works/pi/blob/b097416cc66f5690f33d573d4ffd4f6f7ef9816c/packages/coding-agent/docs/compaction.md) · [透明压缩论文](https://arxiv.org/html/2610.20116) |
| DeepSeek 六段式检查点、890 B/token、98%–99.9% 命中 | 已核对的默认摘要源码列出四类交接信息，复用上一请求前缀并追加摘要指令，尚无固定六段式逐字引用的依据。`890 B/token` 是 V4.1-Flash 论文里的全局显存 KV 表示，约为 V4-Flash 的四分之一。常驻 SSD 或主机内存的持久 KV 约为前代八分之一，两者采用不同口径。API 文档说明磁盘前缀缓存为尽力服务，可读实报命中与未命中字段。 [摘要器](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/compaction/compaction-basic/src/summarizer.ts#L21-L53) · [模型论文](https://arxiv.org/html/2609.19969) · [API 缓存](https://api-docs.deepseek.com/guides/kv_cache/) |
| Orca 的 636 场会话与逐步裁剪涨价 38%–116% | 找到作者报告和公开插件。帖文把会话审计结果及相关研究结论一并叙述。公开仓库证明插件支持缓存期限和压缩阈值策略，本次未找到足以独立复算涨幅的原始调用和成本口径。OpenAI、Claude、DeepSeek 的缓存保留行为依模型、产品与配置变化。缓存恰好失效时，可能减少重写热前缀的机会成本，仍需计入摘要推理、重新预填充或写入及延迟。 [作者报告](https://www.reddit.com/r/ClaudeCode/comments/1yf163l/audited_context_compaction_on_636_cli_sessions/) · [Orca 插件](https://github.com/devopsfortunato/orca-auto-compact) · [OpenAI 缓存](https://developers.openai.com/api/docs/guides/prompt-caching) · [Claude 缓存](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) · [DeepSeek 缓存](https://api-docs.deepseek.com/guides/kv_cache/) |

**BetterMe 的压缩实验**应固定任务、依据、模型版本、调用预算和缓存状态。依次比较当前项目回执折叠、保留原文并将大输出移出窗口、增量结构化摘要加原文尾部。摘要允许增补或显式更正，同一条用户要求的旧值须能审计。用户最新更正、仍有效的授权、证据坐标、产物版本和已提交回执由程序读取。沿用现有任务账本及其修订，避免为上下文另建一个可独立漂移的状态源。以多轮后的正确率、原文引用准确率、重复读取、输入与缓存 token、每任务总成本计分。`3 KB`、`15 行`、`25k` 先作试验值。大输出预览按结构保留关键字段和原文定位，以免将结论裁在预览之外。同一套授权校验覆盖摘要、引用回读和断点续跑。 [BetterMe 现有项目编译](../../apps/agent-host/src/kernel/project-context-compiler.ts#L100)

## 检索权限与知识派生

**采用「授权约束进入召回排序，正文挂载前再验」作为产品规则。** 先在全库取 `Top-K` 再删未授权内容，会漏掉有权限但全局排名较低的文档。搜索引擎内部的后过滤与把越权正文返回应用是两种行为。若条件稀疏，仍要测授权内召回的完整性，并保证正文、分数、计数、调试和缓存都遵循授权策略。 [Azure 过滤时点](https://learn.microsoft.com/en-us/azure/search/vector-search-filters) · [Azure 文档级权限](https://learn.microsoft.com/en-us/azure/search/search-document-level-access-overview)

1. **关系库或源系统提供权威授权。** 对本地资料可由 Host 读取账户、工作区、用户组、文档授权及版本，对企业连接器需尊重源系统权限与同步时效。`scope_id` 便于复用组映射，也要能表达少数文档例外、继承中断及撤权。缓存必须按当前身份及权限修订隔离。过期或无法确认权限的企业来源要么实时复核，要么暂不挂载。
2. **两路查询共享可信范围。** 将允许的资料 ID 或权限约束送进全文和向量候选生成。同一 scope 无授权记录时返回空。RRF 后重读权限与文档版本，再让重排器和生成模型看正文。点击引用、重跑旧任务、写回草稿或导出时独立鉴权。底层使用 SQLite FTS5 和现有 Int8 路径即可先测。评估 `sqlite-vec` 时用真实查询计划和授权候选集合证明条件在 KNN 排序前生效。当前 BetterMe 临时索引接收的已是调用方授权资料。 [当前检索](../../apps/agent-host/src/kernel/authorized-evidence-search.ts#L8) · [sqlite-vec 查询架构](https://github.com/asg017/sqlite-vec/blob/main/ARCHITECTURE.md)
3. **记录派生内容依赖。** 摘要段、实体边、时间线或生成的 Skill 都应保留贡献来源及版本。若一条结论依赖 A 与 B，读取者同时具备两份材料权限才可复用，或者用其可读来源重新推导。若一条结论有独立可验证的两个来源，可用其中获准的那份支撑。按合适的权限域预计算能简化实现。撤权须联动摘要、图、搜索、提示投影、待审产物和引用。已发送给模型的资料只能从以后的调用中切离，供应方数据保留另按其能力处理。

- **Onyx 与 Glean。** Onyx 的公开 OpenSearch 路径使用归一化后加权平均融合，已经构成「默认都用 RRF」的反例。源权限同步依版本及连接器能力。Glean 公开了权限处理和 Code Search 的词法、稠密检索，公开信息不足以确立整个产品的默认融合和重排组合。 [Onyx 检索源码](https://github.com/onyx-dot-app/onyx/blob/main/backend/onyx/document_index/opensearch/search.py#L116-L187) · [Onyx 访问控制](https://docs.onyx.app/security/architecture/access_controls#document-access) · [Glean 代码搜索](https://docs.glean.com/security/how-code-search-works)
- **RAGFlow。** Go 重写与知识编译有公开说明，`v1.0.0` 有针对切片的 `grep_chunks`，新版采用 Agentic Chat 模式，旧四档思考模式在 RC2 已被替换。作者的检索实验记录了编译结构对特定测量条件的影响，各类产物的收益需要按任务评估。 [发布说明](https://github.com/infiniflow/ragflow/blob/main/docs/release_notes.md) · [v1.0.0 检索工具实现](https://github.com/infiniflow/ragflow/blob/v1.0.0/internal/agentic_rag/agent.go#L495-L510) · [检索实验](https://arxiv.org/abs/2610.41172)
- **LightRAG 与 Microsoft GraphRAG。** LightRAG 提供基于图的局部、全局及与向量结合的查询。Microsoft GraphRAG 的索引产物包含社区结构和社区报告。两套设计可以用同组跨项目问题对照。 [LightRAG 查询模式](https://github.com/HKUDS/LightRAG/blob/main/lightrag/base.py) · [Microsoft GraphRAG 输出](https://github.com/microsoft/graphrag/blob/main/docs/index/outputs.md)

## 沙箱、微应用与 Skill 的发布闭环

**先验证一个本地、可撤销的工具型微应用，例如用合成词表的英语术语练习台。** BetterMe 已经有 QuickJS 候选逻辑测试和受审模板构建，沿用这两个入口验证生成、无账户的预览、界面冒烟、审批、固定和卸载。需要完整终端或构建链时再用独立运行环境。Nono 的 Linux 文档采用 Landlock 等内核机制，Anthropic 的本机 Claude Code 文档采用 bubblewrap。Rivet 的当前文档把 V8 guest JS 与 WASM 程序区分，供应方的单项冷启动指标不能直接代入 BetterMe 的 Electron 端到端延迟。 [BetterMe 测试入口](../../apps/agent-host/src/sandbox/coding-engine.ts#L117) · [受审模板](../../apps/agent-host/src/sandbox/build-service.ts#L39) · [nono](https://www.nono.sh/os-sandbox) · [Anthropic](https://www.anthropic.com/research/how-we-contain-claude) · [Rivet 进程模型](https://rivet.dev/agentos/docs/architecture/processes/)

- **固化审批对象。** 保存代码、固定依赖和 manifest 的内容摘要以及测试回执。审批绑定该版本与所请求的能力，扩权或更新需重新校验。预览页以隔离来源运行，通过窄接口向 Host 请求数据，宿主在每次调用检查权限。构建、预览、固定到工作台和外部发布各自有回执。预览的浏览器会话不继承招聘浏览器登录态与宿主凭据。
- **测试行为和边界。** 无头冒烟覆盖实际渲染及主要按钮，领域测试覆盖输入边界，Host 权限测试覆盖未授权读取、写入、外发和撤销后重开。出现运行时变更时重建审批依据。对用户可展示步骤、通过的用例、所申请的数据范围和撤销入口。
- **技能候选和启用各有生命周期。** `SKILL.md`、示例及脚本可作为带版本的候选。Host 验证测试、来源、声明权限和适用范围，由用户决定持久启用，并保留禁用或回退路径。两次成功采纳可作为评估数据。权限依据由用户审批和 Host 规则决定。按任务与模型能力选择提示配置，评测窄工具集、小模型样例和旗舰模型简洁说明在同一任务下的效果。 [Agent Skills 规范](https://agentskills.io/specification)

选型数据应按同一启动条件测量。E2B 文档给出完整沙箱恢复约一秒的厂商估计，区分完整与文件系统快照。Daytona 的 <90 ms 指预热模板的 provision，fork 的内存支持还随平台变化。Sprites 的约 30 秒指进入 warm pause，长期冷却后保留磁盘但不再保留运行内存和进程，连接需重建。Rivet Node 集成由原生 sidecar 执行，桌面集成需要验证包内故障隔离。实际比较至少记录冷启动、热恢复、应用端口可用、连接重建、RAM 与磁盘保存范围。外部写入仍靠独立持久的业务回执对账。 [E2B 持久化](https://docs.e2b.dev/sandbox/persistence#pause-and-resume-performance) · [Daytona2 预热部署](https://www.daytona.io/dotfiles/daytona2-agent-infrastructure-requires-more-than-kubernetes) · [Daytona 生命周期](https://www.daytona.com/docs/cli/sandboxes-and-resources#daytona-sandbox-fork) · [Sprites 生命周期](https://docs.fly.io/sprites/concepts/lifecycle#active-warm-cold) · [Rivet 架构](https://rivet.dev/agentos/docs/architecture/)

## 推荐施工顺序

1. **第一期重用现有 Kernel，贯通岗位版简历。** 把一次工具调用保存为一个带授权和证据版本的回执，从同一回执投影模型用的最小观察、UI 用的结构化进度和授权审计。先交付客户端断线恢复、Host 重启续跑、撤权后停止挂载、重复采纳只写一个版本。把精确产物索引与两路权限检索列为验收条件。
2. **第二期在这条链路上比较检索与上下文策略。** 用同一组账号、资料和任务做授权回归，测多轮后的证据完整性、错误施策、重复查找与真实 token 成本。对当前 SQLite 检索、可选语义向量和不同压缩触发策略做独立对照。双时态查询先沿用个人陈述和资料版本，图谱采用条件由跨材料查询实测决定。
3. **第三期独立验证生成资产。** 先验证一个本地微应用的最小闭环，再扩展到受授权的数据工具和可审核 Skill。通过所需平台的隔离、撤权、升级和恢复验收后确定支持的沙箱类别。将产品承诺绑定功能验证和测量条件。
