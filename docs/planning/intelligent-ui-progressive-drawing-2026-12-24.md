# Intelligent UI V2：逐步绘制而非仅流式文本（2026-12-24）
状态：设计提案，当前候选不变，不是本轮已交付功能。源码核对，不新增模型测试或推断官方未披露的实现。

## 为什么现在不是像打字机一样绘制？

SSE 能持续运输字节，但字节尚不构成一张可信的图。需要区分**收到文本、结构闭合、验证就绪、画面可操作、最终提交**五件事。改善前四者不必降低第五者门槛，也不应靠伪造骨架制造已完成感。

| 路线/源码现状 | 已有真实基础 | 仍然缺什么 |
| --- | --- | --- |
| JSON ReplyDocument，`packages/agent-contracts/src/progressive-reply.ts` | 增量 scanner 扫描显式 reply envelope；未闭合 block 为 declared；完整 calculator/simulation 在局部语义核验后可 ready；其余 awaiting_commit/degraded | composition 是完整对象，根节点、引用、约束和子节点尚未闭合时不能当已审定画面。不能把单个任意 JSON 属性当独立 node |
| Program UI，`kernel/program-reply.ts`、`tasks/runtime.ts`、`tasks/execution-stream.ts` | closed draft 进入有界 speculative probe；同 attempt/index/digest 的已验证结果可复用，不多做一次验证；受支持的真实 adapter 能传递闭合通知 | 一段 QuickJS 函数及 initialStateJson 必须完整才有可调用语义；未闭合源码不是可执行程序。Neon 生成中若尚未输出完整 draft，Host 最多有真实 declared/pending；若 native adapter 没提供及时结构增量，也不存在可提前验收的数据。不能仅凭卡片等待时间给某模型/渲染归因 |
| 前端 `LiveStreamingReplyPreview.tsx` + `ProgramUiPreviewBridge` | 匹配 owner/attempt/index/digest 的已验证 live program 候选实际可显示；普通文本显示 typewriter，未验证候选 inert。最终 manifest 仍独立核对 | 大型单一 program 即便最终有 20 个节点，也只有一个整体作者单元边界，不能拿字符串切片驱动内部 React 树。当前不意味着真实 Neon 每次都能在最终回复之前看到 UI |
| BMUI 受限作者流 `bmui-author-stream.ts`、`bmui-author-attempt.ts`、`BmuiStaticPreview` | 显式作者模式已有独立静态单元解析、稳定 identity、已闭合安全投影、受授权 execution SSE、撤销/重连 fencing；非任意 MDX/JS 执行 | 源码搜索 `authorPresentation` 仅有接收端/类型检查，没有生产 provider opt-in。它目前是静态基础和合成测试，尚不能声称真实模型逐部分生成 BMUI；可重用而非重造 |
| L2 offline HTML/MCP App | 现有开发者显式门控的独立静态 admission 与运行期间授权预览；SSE 仅传 ready 身份，资源另行受控拉取，终态/断线撤销 | 不把 HTML 分片直接写进活动 iframe，不重命名静态预览为执行沙箱，更不声称 MCP App 完整生产接入。完整包的脚本/依赖/权限需要原有隔离核验 |

## 建议的逐步绘制协议（分层，不是模板）

1. **作者先定义可独立验收的片段，后填复杂逻辑**。由当前任务决定文字、布局、公式、图、控件或程序，而非按学科硬编码。一个可选的 author mode 使用现有 BMUI 受限语法输出多个独立闭合语义单元；共享主题/布局 token，普通文字与单元混排。先输出真实标题、简要说明、图例或独立有效的图，再输出可执行逻辑。不存在真实数据时只显示待就绪状态，不编造数据，不要求所有问题使用 UI。保留旧 JSON 与程序路由兼容。
2. **复用旧事件通道而非双重模型调用**：现有 explicit source-free author gate 后接一个受支持 provider 的真实 stream callback（仅专用作者输出，绝不把普通用户 Markdown/工具引用送入 BMUI parser）。沿用 incremental scanner / closed unit callback、Host schema、canonical digest。已完成独立静态单元 -> ready projection，未完成 -> declared metadata，待 probe -> verifying metadata；禁止给任何未验证的 HTML/source/projection 运行权限。
3. **按最小验证单元提供画面**。L1 的完整独立 calculator/simulation 已支持早显；评估把 composition 的完整独立子树或分区投影视为独立单元，必须单独闭合、引用与数据依赖完整、局部语义约束通过。跨区关系、动作权限和总体要求仍待 final manifest 统一核验。L1.5 先展示静态图解布局，后由完整闭合的逻辑单元通过 sandbox verifier 再添加真实交互；初版保持现有一个整体 program 及 speculative 验证预算，不执行独立半截函数，不用自动闭标签替缺少语义。若用户中途点控件，使用已验证的本地逻辑，不等待下一次模型回复。
4. **状态稳定是协议，不是 React 动画技巧**：owner/task/turn/attempt/surface/unit/revision 和 digest 精确匹配；追加或补充已验证邻居不能重建已有子树；事件序号去重/顺序 fencing，未知 unit 不执行。程序交互按已核验快照、可允许 action 和本地状态运行；真实运行后续 patch 的状态槽只能按已审计、不冲突的稳定 key 迁移，不能换码后继承旧权限/任意 JS。最终 canonical manifest 确认才能晋升；若 UI 逻辑版本或语义变更，单元隔离重置或显式迁移，不能凭同 title 即覆盖用户已输入数据。
5. **失败优雅收敛**：复用 `kernel/ordered-reply.ts preparePartialReplyDocument` 已有局部保留能力。坏 block/逻辑/后续流只影响其依赖子树，独立已核验单元在合法 final partial 回执中保留；未 durable commit 且断线/撤销/错 lease 则撤回临时画面；不能把 running 前缀当历史已完成或授权操作。分离 "结构已显示"、"局部交互已就绪"、"本轮结果部分完成"，现有诊断下沉，不铺满主视图。
6. **更快但不重复推理**：缓存稳定组件 catalog/协议版本，流式校验以闭合单元为边界，按事件批次合并 patch、requestAnimationFrame 提交；单位级容量、时间、并发预算沿用现有上限。禁止每个 token 启动编译、probe 或额外模型调用；不强制所有请求改为 L1.5。L2 完整包继续独立完成验证后显示；若需渐进，先显示由 Host 核验的原生文字/数据，待包满足运行安全约束再挂载，不在可见 iframe 流式执行不完整脚本。

## 可验证的分期

- 第一片：选择一个能够真正流式返回增量的适配器，仅 explicit opt-in 的真实作者请求；真实 agent answer -> 现有 BMUI parser -> 首个闭合静态单元 -> execution SSE -> React；第二独立单元在第一仍可见时出现。校验 provider chunk split、拒绝旧 attempt/跨账户、普通 Markdown 和工具输出不入作者流；不发新模型调用、不写业务数据。真实现场录屏与可核对回执，不以 mock 演示替代真实结果。
- 第二片：声明式完整 data/geometry 单元逐步 ready；局部交互验证与总体语义验证分层。测试两个完全不同领域、混合文字和 UI、故意截断最后一个单元、局部不合法引用、重复/replay，且已有单元可独立保留进入合法 partial receipt。
- 第三片：安全程序逻辑作为已闭合整体进入现有 candidate verifier；仅有 verified projection 可交互，验证同 key 的状态连续、滑块/播放/暂停/拖动及主题变化；控制快照不能因为后续文字或邻接单元返回而复位，终态以原有 manifest 对账。
- 第四片：评估是否值得实现更细的隔离逻辑编译/原生树 diff runtime；必须先证明真实首可用时间比当前 fast path 改善，而非引入复杂新协议延迟。MCP Apps 与 L2 前端沙箱沿用独立验收，不能共享任意 JS 权限。

对照测量：从用户发送/Host admission 起分别采集 first model token、first declared、first closed、first verified projection、first DOM commit、first independently usable control、terminal、retry count 与各阶段可核对的耗时；注明 unsupported stream 或未观测字段，不把未闭合潜在 UI 算 ready，也不把首屏节约相加到总耗时。对同 prompt/Agent/模型档位做旧 JSON vs BMUI 流式作者 A/B，跨场景含不用 UI 的普通问答；使用截图/带时间的交互录屏、真实状态变化与最终语义验收共同证明改善，并保持权限与 no-default-execution 不回退。
