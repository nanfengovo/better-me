# BetterMe · Intelligent UI 自适应路由与真实契约质量

2026-12-24 · **设计稿，未实现新路由、未改变默认模型或推理档位**。承接 [平台 V2](intelligent-ui-platform-v2-2026-12-24.md) 与 [通用运动运行时](intelligent-ui-motion-2026-12-24.md)。目标不是让所有问题走复杂 UI，而是让 Agent 选择恰当表达形式，在用户指定模型/权限/预算内学会选择成功率高、交互足够、实际好用的路线。不能以学科名、供应商品牌、固定比例或模型声称能力代替真实证据。

## 1. 先区分已有资源与待实现

| 已有源码依据 | 复用方式与边界 |
|---|---|
| `packages/agent-contracts/src/career-task.ts:49–85` · task/root budget、CareerRuntimeBinding 和 PublicRuntime | 复用真实任务/根预算的 calls/time 与用户同意的 runtime。该 binding 只是显示/同意身份，不是模型执行证明。 |
| `apps/agent-host/src/tasks/runtime.ts:131–315,490–499,582–689` · 实际 runtime adapter、provider/模型 slug、fingerprint、原生 CLI/账号与 token 计量 | 从实际 dispatch 的解析结果提取安全身份，而非 UI 所选名字。**不可把整个 settings、baseUrl、profileId、runtimeFingerprint 或凭据 hash 搬进统计层**。 |
| `apps/agent-host/src/kernel/free-chat.ts:176,245–305`、`chat-decision.ts:113–133`、`model-protocol.ts:84–95` · intent、budget、skill catalog、不同 reply 协议 | 复用 intent/已加载 skill 所表达的呈现需求及可用能力；不再默认加一个“要用什么 UI”的模型调用。文本任务不承受 UI 选路成本，技能 guidance 不等于授权。 |
| `career-task.ts:341–400`、`conversation-validation-timing.ts`、`conversation-executor.ts:121–154,426–440`、`tasks/provider-observation.ts`、`tasks/usage-meter.ts` | 现有 generation/turn/attempt/call、validation stage/outcome、provider wall/tokens、error code、候选 probe overlap 足以作第一批统计输入。缺少 route/capability 与 attempt 的明确绑定，需要新版本轻量 receipt；不要复用含 prompt/sourceIds/digest 内容的整个 journal 或 recent 对象。 |
| `kernel/reply-document-acceptance.ts:190–210` 与 `program-reply.ts`、`packages/agent-contracts/src/program-ui.ts:209–210` | 用真实 schema、semantic coverage、QuickJS init 和独立 button/slider/toggle/drag/timeline proof；这些只是约束/采样结果，不能替代用户任务正确性或真实帧率。 |
| `tasks/execution-stream.ts`、`offline-html-author-attempt.ts`、`bmui-author-stream.ts`、前端 preview bridges | 既有已核验的静态局部、临时 lease 与版本边界。BMUI 静态作者流、L2 静态 HTML 仅实验性接线，未有真实 provider 作者路径或正式 UI 持久化；不能放进生产候选当完整交互路线。 |
| `apps/agent-host/src/kernel/budget-controller.ts:73–105` 与 `tasks/usage-meter.ts:27–44,195–222` | 现有近期耗时估计、closing reserve、真实 token 缺失语义继续有效。费用按实际计量与定价回执标注 estimate/unknown，绝不把订阅额度或未报告 token 当零收费。 |

现有 `memory/draft-feedback.ts` 是简历草稿修订记忆，不是通用 GenUI 品质反馈；不要把求职文本、纠错原稿、简历画像复制为 UI 训练数据。

## 2. 复杂度是所需能力，不是模型或领域名

以现有 Agent 意图产出或请求中的**明确约束**构成 `UiIntentV1`（未来可增加标量字段到已有一次模型决策，不能制造必需的额外 planner）。用户目标仍由 Agent 理解，Harness 只根据可验证条件约束路线。不能用“物理→程序、英语→表单”规则。

| 维度（示例能力标签，封闭枚举、可组合） | 可验证问题 |
|---|---|
| `read_only`, `numeric_binding`, `filter_sort`, `discrete_controls`, `draft_edit`, `local_persistence` | 所需数据与真实交互状态有无改变；是否需要用户确认下一轮。 |
| `vector_geometry`, `geometry_relation`, `derived_metrics`, `layer_toggle`, `direct_manipulation` | 图与数来自同一状态/坐标系，指定物体确实移动、独立图层确实变化。 |
| `timeline_seek`, `bounded_playback`, `pause_step_speed`, `state_machine`, `continuous_local_input` | 能否播放、暂停、拖动时间，时钟与可见场景同步；触控/键盘、低帧率及 reduced motion。 |
| `custom_visual`, `custom_canvas_3d`, `cross_round_edit`, `incremental_ready` | 是否实际有自定义绘制或复杂演化需求，能否保持跨版本状态/局部可用。 |
| `explicit_user_approval`, `trusted_data_read`, `external_write`, `backend_execution` | 权限、真实工具、操作回执和后端执行必须另走现有 broker/sandbox；UI 可视化从不扩大权限。 |

分开记录 required（必须达到，否则不是完整交付）与 optional（加分），以及 `interactionClass: none|discrete|continuous|multi_state`、`motionClass: none|seek|playback|custom`、`scopeClass: source_free|authorized_data|reviewed_action`。复杂度仅用于成本/成功率分桶：数值输入数量、状态空间规模、绘制预算等粗粒度桶。不要记录原始题目、领域词、表达意图描述；不把用户的一次内容固定成模板。对模型自主选用丰富交互的普通问题，unknown intent 允许现有回复选择，不强制更复杂路线，也不因为无 UI 而失败。

## 3. 先硬门禁，再找充分、稳健、成本合理的路线

保持 L0/L1/L1.5/L2/L3 现有层次；版本/实际 client/runtime capability 构成 `UiRouteCapabilityManifestV1`，每条能力标明可用客户端、验证器版本、交互权限及降级语义。原生渲染设计 tokens 与 route 互补，而非模型自己发明 CSS。

| 路线 | 适用条件与明示缺口 |
|---|---|
| L0 Markdown/基础卡片 | 文本是合适回答；简单数据展示。若用户明确需要实时操作，L0 仅降级，不记交互成功。 |
| L1 受控 ReplyDocument/A2UI | 可验证的数据、公式、表单/对比/scene、离散联动、声明式可达状态足够时优先。图形存在不等于物理/数学正确。 |
| L1.5 QuickJS typed ProgramUI | 真正需要本地复杂状态、时间轴、独立图层/拖拽的可表示场景；满足 source-free/Host/客户端 WASM 及本地 execution readiness。Host fallback 只有经核验的显式手动操作，不能声称自动播放。BMUI 作者静态预览只是实验性表达通道，不能起到动态执行证明。 |
| L2 HTML/MCP Apps | 自由 Canvas/WebGL 或自带专业工具界面须有独立隔离与 authority。**当前实验 L2 静态预览不能执行 JS**，不能满足自定义动态要求；动态 sandbox 未真正验收，不是可选生产路线。可信第三方资源另行准入与权限，不能混同 model-generated code。 |
| L3 后端执行 | 文件/Shell/Python 等依实际授权与已验网络/资源隔离；输出数据或预览可交由任意安全呈现路线。不是复杂 UI 的默认升级。 |

选择算法：

1. 锁定用户已授权 runtime、model、reasoning effort、权限与 context/window、客户端支持及 contract；默认不切换模型/账号/提供商、不降低用户指定推理档位。只在实际 consent 允许的集合比较模型，否则统计供用户决策。
2. 筛掉未满足 required、不能证明 source/lease、超资源预算、无实际 adapter 支持、未验证隔离的路线。硬失败不可被评分抵消。不满足 required 的选择标记 `partial_candidate`，不是合格路线。
3. 对剩余路线，用该组合真实首验与最终成功率保守估计、p50/p95耗时、实际生成 token/费用、交互/动效质量与用户显式偏好选择。先满足必要可靠性门槛，再找 Pareto 非劣解；在质量相近时较短/较便宜优先，确需丰富视觉时才接受更高开销。用软目标 `E[cost]`、`E[wait]` 与首验概率下界等作决策辅助，不用一个黑盒分数掩盖失败原因，也不把高延迟直接归咎模型。
4. 选路收据只显示“选择/排除的实际能力及预算证据”，不是模型 CoT。生成协议仍约束输出，无固定 UI 品类/领域卡片、无强制 L1.5。Agent 可提出不同声明式组织；Host 对实际产物进行验证并记录它实际走到的路线（计划路线≠实际产物）。

待实现的数据模型（示意，非运行 schema）：

- `UiRouteDecisionReceiptV1`: `decisionId`, `attemptOrdinal`, `routePolicyVersion`, `intentTags{required,optional}`, `interactionClass,motionClass,scopeClass`, `runtimeCapabilityVersion`, `eligibleRouteIds`, `chosenRouteId`, `reasonCodes[]`, `budgetRemainingBucket`, `estimateBasis{cohort,n,bounds,unknown}`。owner-scoped 私有记录的 task/generation/turn 关联复用现有 ordinal；不重复原始内容。
- `UiAuthorAttemptObservationV1`: 主键 `ownerLocalRunKey+generation+turn+attempt+providerCallOrdinal` 幂等落表，维度 `executorId,adapterVersion,providerFamily,modelKey,actualEffort,location,authorProtocol,routeId,catalogVersion,verifierVersion,capabilityProfile,clientRuntimeTier,experimentKind`。实际 dispatch 后填入 resolved identity，不能把 UI 名称当实际 provider。状态 `sent|transport_failed|wire_complete|wire_incomplete|schema_rejected|semantic_rejected|verified|partial|cancelled|unknown`，附分类错误码、白名单 field-category、finishReason 类别、首片/首有效/首可交互时间、验证各阶段耗时与重叠、真实 tokens、计费基础与估计价格版本；不得存错误里的原文/任意消息。
- `UiInteractionObservationV1`: 与 accepted revision/receipt 关联，仅 `eventKind` 枚举、sample/real、`result:accepted_changed|accepted_no_visible_change|failed|not_observed`、elapsedBucket、local/host、帧间隔/long-task/响应时间分桶、用户可操作性检查、视觉检查项 enum。**不记录滑杆数值、拖拽坐标、输入文本、路径、截图、UI props 或私有状态**。未操作不是失败；自动 probe 与真实用户或合成浏览器 fixture 分开。
- `UiTurnOutcomeV1`: 同 turn 聚合首验/最终/是否完整、已满足/缺失必需标签、终止原因、attemptCount、实际调用/重试、E2E耗时、累计费用（未知则明确 unknown）、静态/partial/可交互/最终 accepted receipt 关联；模型返回封口不是正式 commit。可选自愿反馈 `useful|not_useful|visual_issue|interaction_issue`，不纳入默认自动推断。

未知身份用 owner-local opaque cohort，分开实际 provider lane（API、CLI、订阅通道、本地推理等）。自定义 provider/endpoint/model slug 可能有私人命名，默认不出主机；可用稳定本地随机 ID 代替。不同 profile/本机模型量化或窗口/设备 tier 如确实影响协议/延迟，可 owner-local 拆分；不持久化凭据、URL、用户标识到跨账号矩阵。标准模型版本/实际 resolved slug 只用于本地非内容聚合，无法确认则 unknown，不混入明确模型排名。

## 4. 正确的统计口径：首验与最终成功不能混算

按 `Agent executor × resolved model × actual effort/provider lane × UI route × capability profile × protocol/catalog/verifier version` 分组。能力标签同时保存各单项边际 cohort；核心 cohort 用预先批准的粗复杂度 profile，避免任意组合指数爆炸。所有观察标记 `real_authorized|synthetic_benchmark|isolated_replay`；benchmark/模拟不会混入真实用户成功率。视图设计/学科用固定合成任务集验证广度，而非保存真实用户题目。

| 指标 | 分子/分母、不能偷换 |
|---|---|
| 运输/调用成功率 | 完整 wire 返回 / 确认发出的实际 author 调用；429/网络/超时分项，unknown回执单列，避免盲重试。未启动/用户取消单列。 |
| 首次契约成功率 | 第一次已确认生成候选且覆盖 required、过当前 schema/semantic+约定 proof / 同 cohort 的首次可评价 author 候选。输入不完整、模型截断记独立不完整，而不是从表中消失；完整但无所需交互为失败。同步报告端到端首次成功 / 请求 author 的可评价 turn，避免美化只看有效 wire。 |
| 交互正确率 | 指定能力复核通过 / 实际 probe 的该能力机会；分别统计 synthetic probe、真实浏览器QA、实际用户操作，未测=未知。拖拽柄变化而图形不动、时间轴标尺变化而图形不变，均不能记通过。 |
| 最终完整成功率 | 经过有限重试且最终提交完整 required、交付身份匹配 / 被请求且具备路线机会的 turn（明确取消/不可用/未知分别呈现）。partial 单列，不因后续用户改变要求或点击接受而 retroactive 改成原始任务成功。 |
| 视觉/动画体验 | 首片/首可用/实际播放可见变化、事件响应p95、浏览器实际frame/presentation proxy、暂停后的稳定、低性能/缩窄/减少动效，独立内容正确性+视觉盲评。Node QuickJS计算p95不是浏览器FPS；DOM commit与paint proxy不可混为一谈。默认不采集截图、输入状态，真实用户反馈仅显式给出时计数。 |
| 成本/延迟 | 每 attempt 和整 turn 分开，actual provider tokens only；未报告不置零。首验降级后额外调用/重试的成本不得归给最后路线。probe overlap 依现有 monotonic receipt 区分，不能与 model wall 双计。 |

冷启动与稀疏统计：无样本标为 **unknown**，不自动判某品牌好/坏。先依据硬能力目录与相同协议的合成留出 benchmark（仅测试基线）；真实可行路线用简单中性 Beta(1,1) 先验或同协议层次先验，成功/失败独立更新，明确列 `n` 和95%区间，先验非真实证据。样本 <10 只记录不排序；10–29 显示暂定区间，≥30 且跨独立任务族、区间足够区分才允许自动偏好。数字是 P2 初始阈值待验证，不是 SLA。对稀疏 cell 仅向相同 contract/verifier/route 的能力边际或匹配 executor/model 父 cohort 收缩（权重有上限），不得跨 UI 路线和协议无差别继承；无父证据退回能力规则而非猜测。首次生成与修复候选分桶；多次重试来自同任务，不是独立任务成功样本。

验证/编译版本变化增加新的 cohort；只在明确兼容的 minor schema 变更且旧候选重验一致时迁移权重。重大语法、组件目录、adapter 版本升级或新能力需要重新冷启动；旧记录保留为对照，不覆盖。滚动30天/最近200可评价 attempt 的本地统计与可配置衰减（版本和设备变化明示），不要用陈旧质量声誉压住新版本。模型固定别名变化以实际 resolved model/供应商版本或 unknown 表示。路由自身选择会制造选择偏差；只有预注册相同条件、随机或交叉顺序的对照实验才能直接比较模型/route，普通在线聚合用于提示风险，不宣称因果排名。不为探索擅自发用户付费请求；利用正常已授权任务自然更新数据，额外对照必须明确批准。

成本模型：用已有 provider wall/token receipts 直接计算近期 p50/p95（样本不足只报范围），预计重试数/终态收益从同 cohort 的重试分布取得；估算费用以实际输入、输出、缓存价格及价格版本，不用“能力越强越贵”的假设。未计量的订阅或本地设备显示时间/模型调用数，费用 unknown；禁止以未知=零贪婪排序。可用预算必须保留当前 turn 完成/工具审批/验证恢复需要的 closing reserve。以用户可配置首可用目标/等待上限作为软约束，不以 SLA 承诺未测速度。

## 5. 有依据的重试，而非把模型推到更强档

| 可验证原因 | 行动（均先核对实际回执与剩余预算） |
|---|---|
| Schema/字面契约错误（如 `invalid_reply_document_blocks`） | 返回当前版本的最小安全 field-category、契约期望和合法示例语法片段，不复制用户数据或完整候选；首次低风险可修复错误最多一次针对性重试，若重复同类错误优先选择能满足 required 的更小表达形式，或诚实 partial/询问。 |
| Semantic/视觉关系/交互 probe 不通过 | 区分公式/状态/图层/实际动画绑定等失败；针对验证结果修，不能静态替换并宣称已完成；可降级为有用正文+通过验证的独立部分。 |
| 长度截断、context/window 不足 | 区分 provider finishReason=length 与本地 budget，按真实剩余窗口缩短表达而不删 required；可适度拆分已闭合独立单元，无法完成则说明未交付范围。不可静默放宽 provider/换账号。 |
| 429、网络中断、超时、结果未知 | 不把它计为契约失败；停止未知可能已计费请求，先对账；按现有限流/预算/恢复机制，只有确认可恢复且用户当前同意的通道才继续。 |
| 权限、数据、隔离、客户端能力不足 | 不重试突破门禁；改满足同需求的批准路线或说明缺口/申请必要授权。L2 静态、Host manual fallback 均不能假冒动态播放。 |
| 部分已通过独立块/终态未完整 | 只复用已封存、身份一致的可验证块；若后续补齐需要模型调用，显式提示预算与未完成点。未知回执不重放外部动作。 |

保持现行 conversation executor 的调用/校验/记账身份、预算控制、去重及最终 manifest。首轮 targeted retry 上限建议按路由 v1 逐步接入（在原 task预算内，默认最多一次；当前既有纠错上限不自动扩大）；只有错误类别已改变且预期能满足 required、剩余预算仍可结束时才考虑再尝试一次。失败回执用于统计，不由 selector 改写历史。

## 6. 用今天真实 DS 结果示例，不能下品牌结论

16:49 已记录同一道虚构抛物线题的真实 OSAgent × DeepSeek V4 Pro：**实际产物选择 L1 composition，3 model calls、0 tools、约55.7s、2次拒绝后 partial**。两次错误是节点 `updates` 数组 too_small、两个 `formula` custom validation（验证1.368ms、3.830ms，partial 4.514ms）；三次实际模型阶段22.340/18.619/14.357s，未调用 program_probe。见当前 [.agent-memory/activeContext.md](../../.agent-memory/activeContext.md) 16:47阶段核验记录；时间是该具体运行，不是模型 SLA。

按新统计：一次首验契约失败、三次已确认模型调用，两个结构/语义拒绝，一次部分交付；最终完整成功记0/1，partial 1/1；没有 L1.5 样本，不能据此记 QuickJS 失败或动画运行时耗时。目标是要求的互动/可视表达，有已验证部分才记录其覆盖标签；没有真实动画帧数据就 unknown。这个 cell 目前样本极少、该题该版本特定，不得推出 DS 全局差，也不能自动把模型换成 GPT 或强迫 L1.5。下一次同意范围内优先纠正 L1 的明确契约错误反馈；若模型选择的 L1 不足以表达明确连续播放/复杂拖拽且 L1.5 客户端和源范围可用，才将 L1.5 纳入可选方案并独立记录路线实际成功率。需要开放式3D而只有静态 L2 时诚实说明，不做假动画。与 Gemini 比较需相同用户要求、同等权限和预算、内容正确与操作实测，不能只比较视觉截图。

## 7. 实施顺序与验收（只规划，待确认）

1. **P0 Shadow receipt**：在 `conversation-executor`/现有 provider observation/validation timing 归并点生成 owner-local 版本化枚举 receipt；不改 routing、不增加模型/工具调用。验证 rejected/partial/length/429/取消/未知/重试/相同 ordinal 去重、跨 owner 拒绝、历史格式兼容、无原始数据、实际 usage 对账。不把旧 journal 含文本错误整体复制。
2. **P1 能力清单与控件证明**：基于实际 renderer/adapter 与已验 sandbox versions 注册动态能力；单元测试 capability gating 和 no-hidden-call；纯文字仍L0、L1普通对话不回归、source-free+复杂状态可选L1.5、未验动态L2拒绝。对每个 proof 单独合成正/负例，不写领域硬路由；合成/真实Browser/Electron/商模结果来源分开。
3. **P2 观察评级和用户可视矩阵**：只展示实际 Agent×模型×路线×标签、n及区间、首验/互动/最终/partial、费用basis、版本与失败分类；对照45°题与至少现有独立学科holdout、多轮改需求。冷启动、低 n、版本切换、样本撤除、unknown cost 不误排序。用户可选采纳视觉反馈；无声观察不把每次点击变长期画像，默认不上传遥测。
4. **P3 可控 adaptive routing**：先 feature-off/shadow 报告与现状差异，合成数据用不同任务随机排序、不新增未授权付费调用；然后开发者批准的同模型灰度，用户明确指定模型/回复形式不被改写、budget/权限不会扩大。实际最少一次 side/desktop 同版本交互验证、多轮状态保留、收益/失败任一恶化可回退同旧策略。只有版本化证据覆盖时才逐步采用统计偏好。完整 Web/Electron/CI 验收未过不得默认开启。

数据治理：仅 owner-local 统计数据库/有界内存，默认不建跨账号共享模型画像；明示支持删除本地统计并根据已有用户数据清除语义同步撤销，短期去重记录与聚合 retention 明确（默认设计30天/最近200项，具体容量通过实测）。不要导出 taskId/session/token/文件路径/URL、原用户文本/草稿/开源代码、模型私有思考或截图。不用“长期记忆”默默上传品质反馈。仅可选的、经过匿名/聚合审查的统计导出，保留分母、版本和不确定性，不回流用户正文。
