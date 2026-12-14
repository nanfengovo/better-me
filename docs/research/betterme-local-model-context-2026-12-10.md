# BetterMe 本地小模型的上下文预算与长对话 · 2026-12-10

BetterMe 可以在本地模型第一次请求前给生成留出空间，并按权限和任务需要编译每轮材料。先精简重复协议和旧回执，再保留用户约束、待回答的问题、可回读的证据和近期原话。对话能持续多久、单轮运行容量、模型能否正确使用已经放进去的信息，由不同机制决定。

## 这次 4,096 token 故障能说明什么

| 同一真实任务的脱敏回执 | 输入 token | 生成 token | 结果 |
| --- | ---: | ---: | --- |
| 第一次请求 | 3,706 | 390 | `finish_reason: length`，用户可见正文为空 |
| 原任务的精简重试 | 486 | 131 | 返回回复 |

该次运行观察到已分配窗口为 **4,096 token**。第一次输入约占窗口 90.5%，输入和生成恰好相加为 4,096，和生成耗尽剩余空间的解释一致。生成计数包含模型实际生成的 token，可见正文是兼容端解析后返回的 `message.content`。现有记录无法还原这 390 个 token 的细分。重试同时缩短提示和关闭推理输出，回执只能支持两项调整的组合结果。另一次合成澄清表单在本机复现，输入从 3,627 降至 366，那是独立样本。本次只读查询时本机 Ollama `0.40.17` 未加载该模型，当前分配窗口未测得。 [既有复现记录](../../.agent-memory/activeContext.md#当前焦点) · [Ollama Chat 字段](https://docs.ollama.com/api/chat)

代码中，普通自由对话会序列化完整会话、任务状态、预算、用量和回执，并附加回包规约。原地重试使用更短的提示和系统指令，保留原会话材料，同时在本地 Ollama 兼容请求里覆盖 `reasoning_effort: "none"`。运行时还传 `response_format` JSON Schema。 [普通请求](../../apps/agent-host/src/kernel/free-chat.ts#L143) · [精简请求](../../apps/agent-host/src/kernel/free-chat.ts#L125) · [系统指令](../../apps/agent-host/src/kernel/model-protocol.ts#L81) · [运行时请求](../../apps/agent-host/src/tasks/runtime.ts#L239)

本轮还用同一份 129 UTF-8 字节的中文合成输入（后端岗位及稳定、薪资、通勤诉求），离线调用真实的 `freeChatPrompt()` 和 `careerTaskProtocol()`。普通路径系统指令 1,568 字节、渲染后的用户提示 12,996 字节，共 14,564 字节。精简路径分别为 368 和 1,224 字节，共 1,592 字节。计量范围是 BetterMe 生成的提示文本，实际模型模板、`response_format` 和 tokenizer 的开销均待测。这对复用较短的首轮协议提供了直接证据。 [提示生成](../../apps/agent-host/src/kernel/free-chat.ts#L125) · [协议生成](../../apps/agent-host/src/kernel/model-protocol.ts#L81)

## Ollama 运行容量如何确定

| 要查的量 | 依据与使用方法 |
| --- | --- |
| **模型上限** | Google 的模型卡给出 Gemma 4 E2B/E4B 最大 128K、其余所列变体最大 256K。当前本机 `gemma4:e2b-it-qat` 的 `/api/show` 返回 `gemma4.context_length: 131072`、Q4_0 权重量化，支持 `completion`、`vision`、`tools` 和 `thinking`，模型参数里未显式设置 `num_ctx` 或 `num_predict`。Q4_0 描述权重，KV cache 另有运行配置。BetterMe 历史实测也观察到该模型元数据 131,072、默认 runner 实际 4,096 的组合。 [Gemma 4 模型卡](https://gemma.ai/models/gemma-4/model-card/#dense-models) · [Ollama Show](https://docs.ollama.com/api/show) · [BetterMe 历史报告](../reports/task-benchmark-collection-2026-11-12.md) |
| **当次推理容量** | 对已加载模型，用同一 Ollama 实例的 `GET /api/ps` 返回的 `context_length`，核对模型名和 digest。CLI 的 `ollama ps` 也有 `CONTEXT` 和 `PROCESSOR`。未加载、数据缺失或绑定变化时记为未知，可由 Host 使用该运行配置已验证过的保守预算。配置值与观测值都带时间和模型身份，避免把旧 runner 的结果套到新请求。 [运行模型接口](https://docs.ollama.com/api/ps) · [Ollama 上下文文档](https://docs.ollama.com/context-length) |
| **配置与输出上限** | Ollama 原生请求用 `options.num_ctx`，服务可设默认 `OLLAMA_CONTEXT_LENGTH`，模型可在 `Modelfile` 指定 `PARAMETER num_ctx`。标准 `/v1/chat/completions` 请求字段没有 Ollama 原生 `num_ctx`，兼容文档列出 Modelfile 路径。`num_predict` 是原生生成上限，兼容端按支持字段传生成上限。设置上限之后仍需在输入里空出相应空间。 [Ollama FAQ](https://docs.ollama.com/faq#how-can-i-specify-the-context-window-size) · [Modelfile](https://docs.ollama.com/modelfile#valid-parameters-and-values) · [兼容接口](https://docs.ollama.com/api/openai-compatibility#setting-the-local-context-size) |
| **实际消耗** | 原生 `/api/chat` 报 `prompt_eval_count`、`eval_count`、`done_reason`，有的版本还报 `prompt_eval_cached_count`。兼容接口用 `usage.prompt_tokens`、`usage.completion_tokens` 和 `finish_reason`。这些计数是调用后的观测。若引擎先裁剪了历史，较小的输入计数也无法证明原本发送的消息完整进入窗口。未知字段保留未知。 [原生 Chat](https://docs.ollama.com/api/chat) · [OpenAI 兼容转换源码](https://github.com/ollama/ollama/blob/v0.40.17/openai/openai.go) |

Ollama `0.40.17` 的 `chatPrompt` 在启用裁剪时，从头依次去掉旧消息，保留 system 和至少最后一条消息，按渲染后的提示比较 `NumCtx`。图像部分使用近似开销。该前置裁剪比较中没有减掉生成预留。runner、后端和版本对更长输入及生成到边界的处理可能不同。BetterMe 应在请求前控制材料，并用原生严格参数做受控验证。项目已有一条独立的原生工作流显式设置 `truncate: false`、`shift: false` 和有界 `num_predict`，这一能力的覆盖范围取决于调用入口。 [Ollama 0.40.17 chatPrompt 源码](https://github.com/ollama/ollama/blob/v0.40.17/server/prompt.go#L23-L79) · [BetterMe 现有独立工作流](../reports/career-os-runtime-configuration-2026-11-09.md)

扩大窗口会增加 KV 缓存等运行内存，并可能导致更慢的 CPU/GPU 分摊或并发下降。Ollama 文档说明并发会放大分配需求，Flash Attention 与 KV cache 量化的可用性取决于后端。KV 与模型权重量化各自要看质量与资源实测。官方上下文说明也给出按 VRAM 档位分配的默认值，FAQ 的默认 4,096 描述不能代替实机核对。现有机器系统内存 16 GiB，仅凭此不能确定哪一档能持续运行。 [上下文与 offloading](https://docs.ollama.com/context-length) · [并发、Flash Attention 与 KV cache](https://docs.ollama.com/faq#how-does-ollama-handle-concurrent-requests)

## 从 Pi、Codex 和研究可借用的做法

| 做法 | 原始证据与适用边界 |
| --- | --- |
| **先按确定规则隐藏旧工具结果** | JetBrains 在 SWE-agent 和 SWE-bench Verified 上对照完整回放、遮蔽旧工具观察和模型摘要。多组设置里，遮蔽缩小开销且求解率与摘要相近。轻量模型的另一份 Pi 预印本报告，保留原话、标记省略、按需回读，有助于某些事实和约束探针。其本地模型为 27B Qwen 与 31B Gemma，回读可额外调用模型，测试和 BetterMe 4K 的小型号有明显差异。BetterMe 可以先采用无需推理的结果投影，将不可回读或与当前决定直接相关的内容留在窗口。 [JetBrains 论文](https://arxiv.org/abs/2508.21433) · [Pi 预印本实验和限制](https://arxiv.org/html/2610.20116v1#S5.SS4) |
| **摘要绑定原文边界，并接上近期原始消息** | Pi 将结构化摘要和 `firstKeptEntryId` 写进会话，后续由摘要接原始尾段，切分时保持工具调用与结果关系。阈值预留及近期尾段默认分别为 16,384 和 20,000 token，方法可借用，4K 需要重新设定参数。Factory 的工程说明也用持久摘要和锚点，仅增量总结新增的旧区间。两者是设计先例，摘要保真仍要做本地对照。 [Pi Compaction Reference](https://docs.pi.dev/latest/compaction) · [Factory Compressing Context](https://factory.ai/news/compressing-context) |
| **系统持久化约束与状态** | 侧约束研究在模拟场景中观察到，摘要会漏掉需要长期延续的限制。BetterMe 的授权、撤回、用户明确更正、确认版本由 Host 按原记录核验。用结构化摘要承载进展、待解决问题、结论出处和下一步。模型产生的摘要可以指向这些状态，只有经过验证的用户决定和业务回执才写入对应记录。 [侧约束丢失预印本](https://arxiv.org/abs/2608.11242) |
| **保留当前会话与可检索的工作记录** | Codex 支持阈值触发压缩。OpenAI Responses 的压缩项可在受支持模型里延续状态，其服务端格式为不透明的检查点。Codex 公开客户端还有本地压缩路径。对 Ollama 复用可审计的文本检查点与重新装载关键输入的思路。 [Codex 本地压缩源码](https://github.com/openai/codex/blob/0f2f1d2c848b00d98373915bbeed986f4df56438/codex-rs/core/src/compact.rs#L425-L500) · [Responses Compaction](https://developers.openai.com/api/docs/guides/compaction) |
| **长窗口和长任务都要测质量** | Lost in the Middle 的多文档问答和键值检索实验观察到位置影响，RULER 在一些受测模型上显示长窗口的任务质量先于标称容量下降。CompactionBench 用持续出现新要求的多轮编码任务测反复压缩，指出只在第一轮堆长材料难以代表重复压缩。BetterMe 应用实际的跨轮更正、跨文档引用及重复填满预算来测。 [Lost in the Middle](https://aclanthology.org/2024.tacl-1.9/) · [RULER](https://arxiv.org/abs/2404.06654) · [CompactionBench §3](https://www.microsoft.com/en-us/research/wp-content/uploads/2026/10/CompactionBench_preprint.pdf#page=3) |

## BetterMe 可以怎样验证

1. **在每次模型分派前检查输入预算。** `可用输入 = 当次运行容量 − 生成预留 − 计数安全余量`。4K 自由对话可先试 `4,096 − 768 − 256 = 3,072`。这只是一个待校准的试验上限，生成预留包含思考、JSON 封装和正文，输出限制要设为与预留一致的上限。针对长回答或业务卡片可单独设置目标。输入估算以实际发送的内容为基准，考虑模型模板、消息角色、工具定义、图片和提示里显式注入的 Schema。能可靠匹配模型 tokenizer 和模板时用精确计数。其余用保守上界与历史返回校准，并记录误差。同一份 Schema 在 `response_format` 里用于约束解码时是否进入模型提示，需要按实际端点和模板验证。项目调查已接入字节估计、Schema 开销和超限预检查，可作为自由对话的工程参考。 [项目执行入口](../../apps/agent-host/src/kernel/project-executor.ts#L238) · [项目上下文编译器](../../apps/agent-host/src/kernel/project-context-compiler.ts#L100) · [Ollama Structured Outputs](https://docs.ollama.com/capabilities/structured-outputs)
2. **预算紧张时按边界收缩输入。** 保留当前请求、对应澄清问题和回答、决定能否继续的授权与范围、近期必要原话。把老回执和重复观察折叠为短摘录与稳定引用，保留版本、定位、用途、状态。项目记忆与允许的长期 RAG 仍按当前任务检索，注入与任务相关且仍有权限的片段。模型摘要需要独立预算，只压缩旧区段，并用原事件 ID 记录覆盖范围。正文、数字、版本或引用无法安全省略时，按来源或交付目标拆段，或保留停点并提示现场可选的处理方式。自由对话有独立入口，首步应复用已经精简的相关协议并增加发送前预算检查。 [自由对话模型分派](../../apps/agent-host/src/kernel/conversation-executor.ts#L151) · [既有上下文与恢复研究](betterme-agent-harness-context-2026-12-10.md)
3. **分别验证回包形状、业务保真和恢复。** 普通咨询可比较小型结构或文本由 Host 组装回包的方案，证据产物仍使用对应校验。JSON Schema 可以约束生成形状，`length`、空正文、内容缺失或引用无效要分别识别。纯生成且有剩余预算时可在同一任务做一次有界恢复。已经触发的外部动作以原回执和幂等键核对。固定同一模型、窗口、任务和权限做合成对照，逐项比较精简提示、推理设置、Schema 方式及有无确定性回执折叠。覆盖一轮澄清、旧纠正与新纠正冲突、撤回授权、中文长段、老回执回读和反复压缩。验收看首次有效回复率、约束与出处准确率、空正文或截断率、重试次数、首字和总耗时，以及供应方实报输入输出。 [运行时回包处理](../../apps/agent-host/src/tasks/runtime.ts#L247) · [Ollama 结构化输出](https://docs.ollama.com/capabilities/structured-outputs)

## 首轮改造顺序

| 先做什么 | 验收信号 |
| --- | --- |
| **先跑通 4K 的首轮自由对话** | 普通问答和表单回复使用精简指令及当前回包需要的字段。确认 Host 仍验证授权、证据和写回。通过单轮合成样本做对照，依次改变提示、推理设置和 Schema，各自计量输入与首次有效回复率。 |
| **接上可恢复的材料选择** | 项目调查已有预算估计和回执投影，可以复用其中的计量和安全观测思路。另一个 `compileMultiTurnTaskContext()` 的当前调用见于测试，接进自由对话前须验证引用是否能回读，以及撤权和跨分支恢复。保留原始事件，在合成测试里逐轮核对用户更正、权限、临时工件及来源版本。 [项目上下文编译器](../../apps/agent-host/src/kernel/project-context-compiler.ts#L100) · [多轮证据编译器](../../apps/agent-host/src/kernel/task-context-compiler.ts#L119) |
| **在同一台 16 GiB Mac 比较 4K 和 8K** | 固定模型版本、任务、并发和输入材料，记录实际容量、峰值内存、换页、首字延迟、总耗时和任务正确率。8K 稳定以后再试 16K。普通问答、单段经历改写和长资料研读分开看，避免用一次短对话决定全局档位。 [Ollama 上下文分配](https://docs.ollama.com/context-length) |

## 输入框里的呈现方式

把预算指示融进底部模型选择器，常态只有一条细线和一行读数，例如「预计输入 2.1k / 4.1k」。使用等宽数字、低饱和颜色以及可通过键盘打开的详情。在运行窗口未知时显示「窗口待确认」，百分比由同一运行配置的容量与本轮估算得出。

展开时先给本轮预算分布，将预计输入、生成预留和安全余量标在同一尺度上。只有接近预算、已经折叠材料或必须分段时，才在输入框附近显示一句与当前任务相关的说明和一个操作。上一轮模型实报、延迟、恢复与估算误差留在该轮执行记录中。第一版界面依赖 Host 提供可核对的容量、编译估算和已折叠材料计数。 [目前的输入框上下文组件](../../apps/web/src/components/agent-workspace/CompanionComposerContext.tsx#L20)
