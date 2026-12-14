# Agent 上下文压缩与恢复 · 2026-12-10

BetterMe 可以先把大工具回执改成可按权限回读的引用，再用结构化摘要和近期原始消息维持工作上下文。任务目标、用户更正、授权、审批和业务提交回执应从持久状态恢复。以下对照基于产品文档、固定提交源码、发布记录和公开实验。产品名称按 Codex、Claude Code、Pi 与 DeepSeek Harness 理解。

## 四套 Harness 如何继续长任务

| 实现 | 压缩触发与选择 | 压缩之后如何继续 |
| --- | --- | --- |
| **OpenAI Codex** | 官方工程说明记载过阈值触发远程压缩。公开仓库同时有生成文本摘要的本地实现和远程 compaction 实现，具体路径随运行配置变化。App Server 可通过 `thread/compact/start` 手动触发。 | 本地路径将摘要、受保留规则保护的内容和重新组装的初始上下文写入替换历史，并产生开始、完成事件。远程路径可将受保留规则约束的项目与不透明的压缩检查点一并带进新窗口，部分保留规则受功能开关控制。App Server 通过同一线程的 `contextCompaction` 项报告生命周期。 [Codex 工程说明](https://openai.com/index/unrolling-the-codex-agent-loop/#performance-considerations) · [本地压缩源码](https://github.com/openai/codex/blob/0f2f1d2c848b00d98373915bbeed986f4df56438/codex-rs/core/src/compact.rs#L425-L500) · [远程检查点和保留逻辑](https://github.com/openai/codex/blob/0f2f1d2c848b00d98373915bbeed986f4df56438/codex-rs/core/src/compact_remote_v2.rs#L601-L690) · [App Server](https://learn.chatgpt.com/docs/app-server#trigger-thread-compaction) |
| **Anthropic Claude Code** | 支持接近阈值自动压缩、带关注点的 `/compact`，以及 `/rewind` 后仅总结某一段。产品文档还描述了有条件的空闲压缩。 | 历史变成结构化摘要。项目根 `CLAUDE.md`、无范围规则、自动记忆及计划从磁盘重新载入。目录规则按需重新加载。近期编辑或读取的文件可恢复正文或路径，已调用的 Skill 正文按预算恢复，后台命令和子 Agent 可继续。`PreCompact` 可提供关注点，`PostCompact` 可读取生成的摘要。公开资料足以确认这些可观察行为，摘要算法内部、真实零遗漏率和跨模型一致性仍需实测。 [上下文窗口](https://code.claude.com/docs/en/context-window#what-survives-compaction) · [Hook](https://code.claude.com/docs/en/hooks#precompact) · [空闲压缩设置](https://code.claude.com/docs/en/settings-reference#idlecompaction) |
| **Pi** | 默认以 `contextWindow - reserveTokens` 为阈值，预留默认 `16,384`、近期保留默认约 `20,000` token，可按模型覆盖。工具结果入账后如需下一轮模型调用可检查阈值，也可手动 `/compact`，符合条件的上下文溢出可选一次压缩后重试。 | 从最近消息反向估算切点，将更早区段连同前一个摘要做增量总结。追加 `CompactionEntry` 并记录 `firstKeptEntryId`，用摘要与此后的原始消息重建模型投影。默认结构包括目标、约束、进度、决定、下一步和关键信息，累计文件操作。`/tree` 支持在有共同会话历史的分支间导航，并可沿用离开分支时生成的摘要。默认汇总请求关闭 prompt cache 写入。 [Pi 官方文档及流程](https://github.com/earendil-works/pi/blob/b097416cc66f5690f33d573d4ffd4f6f7ef9816c/packages/coding-agent/docs/compaction.md) |
| **DeepSeek Harness** | 基础后端按目标模型容量、预留输出及 token 计量判断压力。阈值达到后先执行可选的无需模型的工具回执裁剪，重算后仍超标才选安全区段总结。也提供手动操作、切换模型前的压力检查及溢出处理。 | 压缩是可替换能力。日志保留压缩起止、摘要、区间和事件序号，模型视图对已选区间应用替换。开始已落盘而结束缺失可识别为中途崩溃。原始事件仍在持久历史，可供其权限机制允许的重放。 [DeepSeek 官方入口](https://www.deepseek.com/en/harness/) · [基础后端源码](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/compaction/compaction-basic/src/index.ts#L345-L425) · [子系统事件约定](https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/compaction#the-compaction-session-events) |

Codex `0.153.0` 的发布记录另有默认关闭的实验模式，为符合条件的 Codex 后端会话提供 token 用量提示、历史笔记和模型可调用的 `new_context`。该条目只界定这个版本公布的启用条件。产品客户端、开源 Harness 和模型 API 的能力各有自己的版本与配置。Responses API 提供流内 `compact_threshold` 和独立 `/responses/compact`，独立请求的输入仍需先放进模型窗口。Anthropic Messages API 另外提供服务器端压缩与按规则清理旧工具回执，两者有自己各自的保留、计量和兼容行为。 [Codex 0.153.0](https://github.com/openai/codex/releases/tag/rust-v0.153.0#configuration-and-api-updates) · [OpenAI Compaction](https://developers.openai.com/api/docs/guides/compaction) · [Anthropic Compaction](https://platform.claude.com/docs/en/build-with-claude/compaction) · [Anthropic Context Editing](https://platform.claude.com/docs/en/build-with-claude/context-editing)

## 已公开的效果证据

| 来源与实验口径 | 可以采用的结论 |
| --- | --- |
| **NOOA 策略对照。** NVIDIA 作者在自己的 Harness 中比较两种策略。基线在 80% 阈值由 Harness 总结旧历史并保留最近 10 个事件。对照让模型调用上下文 API，并提供 85% 时点指导和使用量提示。OfficeQA Pro v2 的 32K 预算下，GPT-6.1 Sol 分数从 21% 到 56%。Kimi K3 同预算下累计输入从约 6200 万降至 3600 万 token，分数从 41% 到 43%。 | 给模型带归档回读的编辑工具值得做对照。同一研究也发现部分模型会过早调用压缩，移除时点提示后，Kimi 与 DeepSeek 在较大预算中可能失分。研究只涵盖四个模型、两类任务，使用人为缩小窗口模拟长期压力。Kimi 的累计输入包含缓存输入。 [实验设计、结果及限制](https://arxiv.org/html/2611.34147v1#S3) |
| **OpenAI ARC-AGI-3。** OpenAI 在该公开任务集中同时启用保留模型推理与上下文压缩。GPT-5.6 Sol 的 Relative Human Action Efficiency 从 13.3% 到 38.3%，输出 token 约减为六分之一。 | 这个结果度量两项设置的组合效果。 [OpenAI ARC-AGI-3 实验](https://openai.com/index/how-two-settings-tripled-our-arc-agi-3-scores/) |
| **BetterMe 的连续调查基线。** 三组配对合成任务，使用脚本化模型，折叠已证明相同的目录回执，报告的全部 Host 提示和 Schema 预留从 `198,856` 降到 `175,500` 字节，下降 `11.74%`。两组证据评分与调用数相同。 | 现有引用折叠在这些夹具中缩小了 Host 输入投影。真实模型的生成质量、供应方 token、缓存和成本需要另测。 [BetterMe 既有实验](../reports/agent-context-efficiency-2026-11-22.md) |

目前这些资料只能支持机制与单项实验比较。要回答四套产品在 BetterMe 求职任务里的保真度与成本排名，需要固定输入、模型和权限，运行同口径的闭环任务。

## 压缩、缓存、空闲整理

**压缩改变模型下一轮会看到哪些 token。** 对新工具结果先返回精确字段和来源定位，大回执放入有权限的附件存储。已有结果在首次发送前成形可避免后续反复改写。窗口逼近限制时，可压缩旧观察及重复信息，并保留近期原文和可回读的记录。原始来源与摘要建立依赖，授权撤回时同步清理后续可用投影，重新构建模型会话。 [OpenAI 前缀指南](https://developers.openai.com/api/docs/guides/keep-prefix-unchanged) · [DeepSeek 工具回执裁剪](https://github.com/deepseek-ai/deepseek-harness/tree/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/compaction/compaction-tool-result-pruner)

**Prompt cache 复用符合条件的前缀计算。** 推理引擎保存的是 KV 张量。匹配受到模型、渲染后消息、工具定义及设置影响，较短的请求仍可能因历史改写触发缓存重建。BetterMe 可记录渲染前能看到的共用前缀字节，以及供应方实际报告的总输入、缓存读写与压缩请求消耗。缺失字段计为缺测。NOOA 后缀 KV 实验最多降低约 15% 每请求 prefill 计算，使用单一开源模型和单一引擎的专用原型，不能换算成通用延迟或账单。 [OpenAI Prompt Caching](https://developers.openai.com/api/docs/guides/prompt-caching) · [DeepSeek 供应方用量字段](https://api-docs.deepseek.com/guides/kv_cache/#checking-cache-hit-status) · [NOOA 的 KV 实验与限制](https://arxiv.org/html/2611.34147v1#S7)

**空闲压缩和记忆整理是两项工作。** Claude Code 的产品文档写的是在符合条件的互动会话中趁缓存到期前压缩当前长对话，默认至少 200,000 token、约一小时空闲、机器仍唤醒，依赖一小时缓存与自动压缩；版本要求以产品文档为准。Letta 研究中的 sleep-time compute 会在下一次交互前主动重整跨轮次记忆。BetterMe 若采用后者，适合先生成合并候选、冲突提示、引用索引刷新建议与过期检查，持久事实通过工作台版本与权限规则提交。DeepSeek 的 Super-agent 属于研究原型，单独说明了工作项、独立会话和人审面板，可作为异步交互设计参考。 [Claude Code 空闲压缩](https://code.claude.com/docs/en/settings-reference#idlecompaction) · [Letta 论文](https://arxiv.org/abs/2504.13171) · [DeepSeek 原型](https://github.com/deepseek-ai/dsh-superagent-prototype)

## BetterMe 可验证的设计

1. **先固定不可丢失的输入。** Host 持久化原始目标、阶段验收条件、用户更正、当前计划版本、来源及版本、授权决定和副作用状态。模型摘要可保留进度、未决问题、证据指针和下一步。恢复时由 Host 从当前可信状态再装载字段，重新验证来源授权和输入版本。
2. **先折叠回执，再试摘要。** 语言模型调用前用可逆引用折叠等价大回执、过长工具结果和重复观察。摘要采用固定 Schema 加近期消息，对工具调用和结果整体切分，每个引用可回读。长任务使用逐段检查点。用户分支或重新指定目标时留独立计划版本并复用仍在范围内的证据指针。
3. **按实际模型比较。** 用同一组脱敏合成任务检查无压缩、等价回执折叠、Host 结构化摘要加原始尾部、模型建议压缩四种模式，并把缓存冷启动和已有前缀分别测量。至少覆盖小本地模型和一个获准的云模型。比较任务正确率、用户更正保留、引用准确率、被撤回证据进入模型的次数、失败恢复、首字与完成延迟，输入输出 token、缓存用量和摘要调用均计入。
4. **用恢复测试约束上线。** 在证据读取后、摘要生成中、压缩结果落盘后分别中断再恢复。恢复后的模型可凭引用定位原文，用户原话及目标、预算、审批约束可核对，同一业务动作只有一张有效提交回执。源文档版本变化、授权撤回、模型切换和压缩失败分别验证。安全与证据断言通过后再比较提速与成本。
