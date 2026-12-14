# BetterMe 小窗口本地模型调研

2026-12-11 · 简历工作室 · 自由对话与简历初诊

## 结论与优先级

这次中断发生在**需求规划完成后、生成正文请求发出前**。失败回合采用的窗口为 4,096，正文最多能放 3,072 个输入 token。本次载荷本身过大，复算还发现了一个可能让精简版继续被拦截的问题。

1. 同一批经历同时放在摘要和完整编辑结构里。按 Gemma 词表复算，原请求文本约 5,333 个 token，单靠调整输出预留无法装下。
2. 预算器按 UTF-8 字节估算。将原句、归属和指标标记整理成单份带编号的材料后，离线约 1,782 个 token，旧预算器仍估成 3,549。优先让请求只携带一次原文，用匹配的词表计数。没有可用词表时，沿用保守估算并自动按经历分批读取。

V9.7 的速度数据覆盖「岗位任务」中选定经历的逐句定制。本次入口是「伴写对话 → 自由对话 → 简历已授权」。两条路径需要各自验收首条有效反馈和完整交付。[V9.7 验收](../planning/betterme-job-journey-v97-acceptance-2026-12-11.md#本轮实际走查) · [伴写提交](../../apps/web/src/components/agent-workspace/useCompanionChatSession.ts#L390)

## 现场还原

只读核对本机 BetterMe 留存的任务事件、交付检查点和 Ollama 服务日志。以下为上海时间，列出汇总信息。调研期间的复算使用离线代码和本机模型词表，模型推理数据来自原回合。

| 所见 | 对应的实际记录 | 如何判断 |
|---|---|---|
| 顶栏 4.2k tok | 当日输入和输出累计 | [用量计算](../../apps/web/src/components/desktop/DynamicIsland-telemetry-vm.ts#L84) · [显示标签](../../apps/web/src/components/desktop/DynamicIsland.tsx#L296) |
| 15:11–15:13，回复就绪 | 上一轮成稿预计 1,015 / 1,792，输出预留 2,048。最后一次调用记录为输入 464、输出 22 | [执行记录](../../apps/web/src/components/agent-workspace/CompanionRunTrace.tsx#L248) · [成稿及复核预算](../../apps/agent-host/src/kernel/chat-delivery.ts#L343) |
| 16:49:23，需求规划 | 窗口 4,096，预计输入 1,269 / 3,072。模型先看到材料种类、用户要求和可用技能 | [规划输入](../../apps/agent-host/src/kernel/free-chat.ts#L163) |
| 16:49:35，模型 12.0 秒 | 本轮唯一一次 /api/chat 返回 HTTP 200，服务日志 11.98 秒，Host 记录 12,018 毫秒，实际输入 507、输出 128。随后选定 1 项技能，记录 5 条交付条件 | [交付计划写入](../../apps/agent-host/src/kernel/conversation-executor.ts#L291) · [Ollama 耗时字段](https://docs.ollama.com/api/chat) |
| 随即停止 | 已有文字交付计划，尚无草稿。错误为 `local_chat_context_limit`。预算校验在调用计数和输入轨迹写入之前，服务日志中该轮只有规划请求 | [拦截点](../../apps/agent-host/src/kernel/conversation-executor.ts#L187) · [错误显示](../../apps/web/src/lib/agent-guidance.ts#L518) |
| 输入框 9.0k / 3.1k | 草稿预览复算 8,958 / 3,072，已折叠一条旧助手回复。成稿指令与预览不同，正文请求另算 | [输入框](../../apps/web/src/components/AgentCompanion.tsx#L355) · [预估函数](../../packages/agent-contracts/src/local-chat-context.ts#L99) |

这次能确定的是应用在发送前返回了预算错误。模型用时涵盖整次规划调用，缺少独立的加载、预填充和首字时间。排查时另见本机磁盘与交换空间吃紧，采样晚于事发，不能据此认定当时发生过内存耗尽。

对比 12 月 10 日的另一例 4K 故障，当时模型已经接收 3,706 个输入 token，生成 390 个后报告长度耗尽。那一例要确保留够输出空间。本次的正文请求停在发送前，优先减小材料体积。两条错误路径应分别回归，避免为放行输入挤光输出空间。[前一例回执](betterme-local-model-context-2026-12-10.md)

### 为什么选了大窗口别名，实际仍是 4K

本机模型元数据给出 131,072，别名的 `num_ctx` 为 65,536。自由对话进入执行器时只读一次运行中模型列表。在本机原生接口路径上，匹配到已加载模型时最多取 16,384。未匹配、读取超时或返回格式异常时取 4,096。随后请求显式传入该窗口并关闭静默截断。此次事件记录直接显示 4,096，无法从已留回执区分具体走了哪一个回退条件或是否命中已加载的 4K 模型。仅改别名或服务默认值，冷启动仍有沿用 4K 的路径。[窗口读取](../../apps/agent-host/src/tasks/local-chat-runtime.ts#L15) · [单轮读取时机](../../apps/agent-host/src/kernel/conversation-executor.ts#L132) · [原生请求](../../apps/agent-host/src/tasks/local-chat-runtime.ts#L56) · [Ollama 运行模型列表](https://docs.ollama.com/api/ps)

## 本机离线复算

本次授权的简历上下文序列化后共 16,096 字节。摘要 3,965 字节，编辑上下文 12,092 字节，余下是外层键名和标点。摘要的 `recentExperience` 遍历了全部 6 段经历，结构化编辑材料里的 38 条原句在摘要中全部能找到。编辑上下文中经历占 10,295 字节，诊断占 1,538 字节。载荷由业务字段组成，没有证据指向 PDF 字体或排版坐标。[摘要生成](../../apps/web/src/lib/resume-agent-context.ts#L69) · [编辑上下文](../../apps/web/src/lib/resume-agent-context.ts#L232) · [同时挂载](../../apps/web/src/components/agent-workspace/useCompanionChatSession.ts#L414)

| 同一交付计划下的输入 | 应用估算 | Gemma 离线分词 | 现有 4K 成稿预检 |
|---|---:|---:|---|
| 完整装载 | 9,202 | 5,333 | 拦截 |
| 仅编辑结构 | 7,211 | 4,282 | 拦截 |
| 仅摘要 | 3,146 | 1,513 | 拦截，且缺少编辑定位与部分归属信息 |
| 目录及单份原句，附短编号与事实标记 | 3,549 | 1,782 | 拦截 |
| 按完整经历分批，前 20 句 | 2,370 | 1,149 | 通过 |
| 后 18 句 | 2,543 | 1,264 | 通过 |
| 对照组，移除全部简历材料 | 1,149 | 459 | 通过，无法给出有依据的简历诊断 |

**测量口径。** 从持久化交付计划、技能选择与会话快照在内存重建 `planChatDelivery`。原回合缺失失败阶段的预算回执，表中该阶段为复算，未计入可能只在进程中存在的临时偏好。预算器将系统指令与提示词的总字节数除二向上取整，再加 160。离线列用本机 Ollama 随附的 llama.cpp 词表模式加载同一 E2B 模型的词表，分别对系统和用户文本分词后求和，未加载推理权重。聊天模板、特殊标记和后端包装另计。交叉检查中规划文本离线为 493，实际回执为 507。两者差值只适用于该次规划。[成稿输入](../../apps/agent-host/src/kernel/free-chat.ts#L198) · [估算与动态预留](../../apps/agent-host/src/kernel/chat-delivery.ts#L380) · [发送字段](../../apps/agent-host/src/tasks/runtime.ts#L275) · [llama.cpp 词表与分词接口](https://github.com/ggml-org/llama.cpp/blob/59b716523/include/llama.h#L333)

**对照发现。** 保持原交付计划和授权材料，仅移除历史消息，估算仍为 9,045。当前「开启新对话（保留草稿）」会重置简历共享，再授权有复发风险。4K 下成稿预留从 2,048 动态降至 768，余量 256，可用输入 3,072。即使拿走全部预留，完整装载的离线词数仍超过 4,096。[新会话按钮](../../apps/web/src/components/AgentCompanion.tsx#L613) · [授权状态](../../apps/web/src/components/agent-workspace/useCompanionChatSession.ts#L581) · [预算下限](../../apps/agent-host/src/kernel/chat-delivery.ts#L389)

**只改窗口的推演。** 维持 9,202 的估算，8,192 窗口最多给输入 7,168，仍被挡住。10,240 窗口可过成稿预检，剩 782 给输出。12,288 窗口可留 2,830。此处仅计算成稿，复核还会带上生成结果。各档内存、首字延迟和输出质量需要另做本机实测。

### 用同一问题复现

另用支付回调、压测、缓存验证、跨团队排错、库存报表五种虚构素材生成中英文两组输入，每组 6 段、38 条，单条用户问题、5 项交付条件。使用工作室的摘要和编辑材料生成器，调用真实预算函数。按经历顺序装包，试加下一段若预计超过 2,700，则开启下一批。2,700 为本次实验留给包装变化的保守目标。表内每格为「应用估算 / 词表分词」。

| 合成输入 | 原始整包 | 单份紧凑材料 | 第一批 | 第二批 | 原句进入批次 |
|---|---:|---:|---:|---:|---:|
| 中文 | 9,490 / 5,302 | 3,850 / 2,066 | 2,515 / 1,315 | 2,347 / 1,211 | 38/38 |
| 英文 | 10,206 / 5,115 | 4,187 / 1,985 | 2,681 / 1,264 | 2,505 / 1,172 | 38/38 |

两组的规划均估算 1,106，成稿均超限。分批后四个请求都满足既有预算。覆盖数指进入输入批次的原句数，模型理解、最终建议质量、汇总覆盖率和端到端用时仍待实测。现有 Host 的预算、历史折叠、授权撤回等 8 项定向测试通过。[预算与窗口测试](../../apps/agent-host/tests/free-chat-task.test.ts#L934) · [超限、历史和撤权](../../apps/agent-host/tests/free-chat-task.test.ts#L1494)

## 开源项目如何把长任务放进小窗口

**单点提问用检索，整体诊断查覆盖。** Open WebUI 专门给 8K 及以下模型建议按 token 与标题分割、限制检索条数、关闭默认全文注入。它给的每块 1,000、取 3–5 块是调参示例。在这次 4K 窗口中，3 块就会挤占系统和问题的空间。LlamaIndex 的 TreeSummarize 会按可用空间重新装包，材料短时直接回答，长时递归合并分段结果。后者适合整份简历审阅，但要给每个发现保留原句索引，避免摘要丢掉否定词或条件。[Open WebUI 小窗口配置](https://docs.openwebui.com/getting-started/advanced-topics/rag-tuning/) · [LlamaIndex 实现](https://github.com/run-llama/llama_index/blob/main/llama-index-core/llama_index/core/response_synthesizers/tree_summarize.py#L21)

**先做目录，再取原文。** Aider 把代码文件之间的依赖用于排序，默认用约 1k token 生成动态目录。Claude Code 提前加载少量常驻说明，后续通过搜索和读取工具补充材料。BetterMe 可以在本地为每段经历生成含章节、稳定 ID、时间和关键词的目录。问某个项目时，只取授权范围内的命中原句和对应事实边界。遇到“整份简历有什么建议”，按章节检查覆盖，避免相关性排名较低的最后一段被跳过。[Aider 代码目录](https://aider.chat/docs/repomap.html) · [Anthropic 上下文工程](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)

**历史和原始证据分开处理。** pi 用摘要和保留边界之后的近期消息重建上下文，独立控制触发压缩的余量与近期历史预算。Anthropic 建议保留决策、未完成事项，优先清掉冗长工具结果。简历初诊可以按阶段交接目标、已确认限制、待核问题和原句引用。金额、指标、本人贡献回查授权的原始版本。首次输入就太长时，清空历史腾出的空间可能为零，此时应拆分材料。[pi 压缩实现说明](https://raw.githubusercontent.com/badlogic/pi-mono/main/packages/coding-agent/docs/compaction.md) · [Anthropic 长任务策略](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)

**先算整次请求，再决定分几段。** 建议每步按实际窗口扣除该步输出上限、安全余量、模板、工具、任务指令和必要历史，剩余空间用于材料。先用代码建立覆盖清单，放得下就直接答。超限时按章节串行读，逐段保留问题、建议及原句 ID，汇总仍超限就分组归并。显示已检查的章节和缺口，失败只重试该段。评估质量时在首、中、尾各放一个需核实的事实，检查建议能否准确指回三处。

## 推理引擎能解决什么

Gemma 4 E2B 的模型上限为 128K，局部窗口 512，局部与全局注意力比例为 **4:1**。E4B 为 5:1。E2B 末 20 层复用部分 KV。官方资料支持这些架构参数，无法据此保证某台机器扩大到 12K 仅增加几百 MB，或断定召回在 16K 固定骤降。长文证据的位置也会影响表现，适合按靠前、居中、末尾分开评测。[Google 架构说明](https://gemma.ai/learn/how-llms-work/) · [Gemma 4 模型卡](https://gemma.ai/models/gemma-4/model-card/) · [Lost in the Middle](https://arxiv.org/abs/2307.03172)

| 手段 | 已核实的能力 | 对 BetterMe 的意义 |
|---|---|---|
| 复用前缀 | llama.cpp 的 `cache_prompt` 可复用相同前缀，重算变化后的部分，另有 slot 保存与恢复接口。MLX LM 也支持将预计算的提示缓存写入文件。[llama.cpp Server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) · [MLX LM](https://github.com/ml-explore/mlx-lm#long-prompts-and-generations) | 稳定规则放前面，问题和动态状态放后面。命中主要减少重复预填充，已缓存的 token 仍占上下文，首次超限得在发送前解决。 |
| 磁盘检查点 | LM Studio 的 mlx-engine v1.8.5 每 256 token 建检查点，恢复最长可用前缀。官方基准使用 36 GB M3 Max 与 Qwen 27B。[LM Studio 实现与基准](https://lmstudio.ai/blog/mlx-engine-agentic-workloads) | 先确定实际引擎和版本。Ollama 文档也列有 MLX 专属会话缓存策略。两套实现的参数和首字延迟应各自实测。[Ollama FAQ](https://docs.ollama.com/faq) |
| 限制 KV 内存 | Ollama 在支持 Flash Attention 的配置中可选择全局 `q8_0`，KV 占用约为 `f16` 的一半。并行请求会增加内存需求。MLX LM 也提示固定滑动缓存过小时质量会下降。[Ollama FAQ](https://docs.ollama.com/faq) · [MLX LM](https://github.com/ml-explore/mlx-lm) | 小内存机器先串行，再试扩大窗口。用 `ollama ps` 核对实际分配和 CPU 卸载，同时观察内存压力、交换量与引用准确率。[Ollama 上下文配置](https://docs.ollama.com/context-length) |

研究上，RLM 把长输入置于外部环境，模型以程序读取片段并递归分析。简历已有天然的经历和原句结构，可以直接用受限读取接口得到主要收益。LLMLingua-2 的压缩需要额外模型，涉及数字、否定、主体和时间范围时仍要逐字回查。TurboQuant 研究的是缓存等向量的低位量化，应用自己的输入检查发生在推理之前。是否采用要先核对引擎支持、延迟和领域质量。[RLM](https://arxiv.org/abs/2512.24601) · [LLMLingua-2](https://arxiv.org/abs/2403.12968) · [Google TurboQuant](https://research.google/blog/turboquant-redefining-ai-efficiency-with-extreme-compression/)

## 建议的产品与实现顺序

### 1. 优先让原会话给出第一份有效建议

- **同一份材料一次传递。** 授权快照留在本地，正文、普通回复、复核共用同一个按任务组织材料的函数。只读初诊保留标题、时序、每段的短编号、原句、职责及指标状态。诊断按需给出。完整定位符、编辑元数据和版本由 Host 本地保管。只有摘要的旧会话仍可读取原摘要。[普通回复](../../apps/agent-host/src/kernel/free-chat.ts#L127) · [成稿及复核](../../apps/agent-host/src/kernel/free-chat.ts#L198)
- **先试一次读完。** 以选中模型与分词器版本、聊天模板为准，计算整次请求，包括系统指令、工具和必要历史，给输出、模板误差留余量。llama.cpp 可提供分词接口。Ollama 路径需先确认能力，可用匹配词表与本地计数，缺失时用保守字节估算与分批方案。只对稳定实现做计数校准，避免把本次误差比例套到其他语言或模型。[llama.cpp 分词](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md#post-tokenize-tokenize-a-given-text) · [Ollama 计量回执](https://docs.ollama.com/api/chat)
- **全篇超限时自动续读。** 先按经历装包，单段过长才沿原句边界继续切分。极长单句保留可回读的原文范围。每批只产出「原句编号、问题、可采取的改法、尚缺证据」，先展示有依据的第一条。由程序维护已读清单，合并前核对遗漏与重复，按优先级给出三条建议。原句进入批次、模型已返回、引文已核验分别计数。
- **只问一段时按需取证。** Agent 选择追问、解释或请求更多原句。Host 只允许访问本轮授权的版本和编号，执行前复验撤回与版本变化。单个项目可复用现有「先检查授权，再读取指定页」逻辑。完整经历归属仍须本人确认，建议写回仍走既有审阅。[项目上下文](../../apps/agent-host/src/kernel/project-understanding.ts#L95) · [证据复验](../../apps/agent-host/src/kernel/project-executor.ts#L546)

### 2. 把恢复和诊断放回发生问题的地方

- 到达额度前就评估下一阶段的材料成本。若走分批，界面显示「正在检查第 2/6 段经历」，并能暂停。某一批失败时保留已读部分、草稿和可复核的进度，提供「从这段继续」。恢复前检查授权、快照版本和本轮目标。
- 在预算拦截前写入仅含数量的记录，列出阶段、窗口来源、预估方法、按材料分项的大小、预留、覆盖数和是否已发送。将「今日用量」「本轮预估」「本次调用实耗」分开标明。新对话和换模型可作为备选操作。
- 进入证据核查或改写时，只传本轮目标、确认边界、待核问题和原句编号。保留用户约束、原始来源和可恢复记录。复核阶段也独立验算，优先使用与建议对应的原句，避免重新加载全套材料。

### 3. 以真实设备表现决定窗口档位

先比较「4K 精简一次读完」「4K 自动分批」「8K 精简」「12K 精简」。在相同模型、同一合成样本、串行请求下，分别测试冷启动和热启动。记录运行窗口来源、模板后 token 计数、加载、预填充、解码、首条可操作建议、全部建议、峰值内存与交换增量。用户看到首条可操作建议的时间须从点击发送开始测量。原生接口当前为非流式，单次请求耗时不能代替首字延迟。[Ollama 窗口](https://docs.ollama.com/context-length) · [非流式调用](../../apps/agent-host/src/tasks/local-chat-runtime.ts#L56)

验收应覆盖两个入口、两种语言、空历史与长历史、超长单段、跨段同名指标、首中尾各一项冲突、取消恢复、授权撤回和旧会话。成功要求为用户一次发问即可获得可指回原句的具体建议，读到所有授权章节才表示全篇完成，无新增数字或职责升级。用同一批样本对比建议质量、时间和资源后再决定是否自动升档。

本轮产物为调研和预算验证。自动分页、精简材料、计数校准、实时进度和重试入口为建议方案，待开发并做端到端验收。
