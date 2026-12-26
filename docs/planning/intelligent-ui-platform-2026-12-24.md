# BetterMe Intelligent UI Platform — 完整平台设计 V1
2026-12-24 · 架构设计草案，基于当前仓库和真实隔离验收，不等于所有能力已经上线。

## 0. 双沙箱验收前提

| 边界 | 当前可核对证据 | 结论 |
|---|---|---|
| 前端 L1.5：QuickJS WASM + Worker + 原生 ViewIR 渲染 | 真实隔离 Chrome 中，真实 BetterMe 自由对话和合成 provider 将闭合 program 提前展示；修复 Vite 显式 WASM URL 后 200 application/wasm，实际点击层数0→1 / 三角形1→3，无新增模型或 Host action。正式回复第一次挂载后变回0，复现短生命周期 renderer 重挂载时交接失败；移交给会话级 controller 后新增 remount 回归和第二次真实 Chrome 复验通过：正式界面仍层数1/三角形3，真实草稿、焦点、光标位置保留，继续键入，ambient guest API 探针通过，浏览器/worker错误0，程序交互POST0。 | 真实前端基本渐进生命周期通过（合成 provider，不代表商业模型或100事件压力）；默认保持旧路径，开发开关实验。 |
| Host QuickJS 纯计算 | capability/program/worker/route/reviewed build/run sandbox plans 总计41/41；实际隔离测试覆盖非 JSON、宿主 API、恶意序列化、循环、超内存、超输出、取消、跨账号、错误身份、迟到回执。 | 承接纯计算和程序预验，不是通用 OS 环境。 |
| 后端 OS 边界：本机 macOS Seatbelt | 运行现有 createSandboxPlan(mode required, allowNetwork false)，真实 /usr/bin/sandbox-exec；独立临时目录可写，授权合成文件可读，未授权合成文件读取、目录外写入拒绝；sandbox 外对照 localhost TCP 连接1，sandbox 内连接0，退出码0。脚本 scripts/verify-intelligent-ui-os-sandbox.mjs，按需运行。 | 本机真实隔离能力已验证，需加入进程预算、artifact 生存周期、取消/回滚、服务代理；Linux bwrap 仅计划测试，云 Micro-VM 尚未实现。 |
| 可见 iframe/MCP Apps | 现有 SandboxedAppHost 固定审核微应用、allow-scripts 无 allow-same-origin；四个审核模板构建、篡改/权限/路径拒绝测试通过。 | 不是任意模型 HTML/JS/第三方 MCP App 通用安全边界，尚须验证导航、资源外泄、桥接、CPU、移动端。 |

**14:21 更新：** 实际前端/本机 OS 后端基本隔离验证均通过，今日同题真实应用的渐进式交接成功。P0剩余真实浏览器100事件/安全矩阵、Web及桌面完整构建/不同模型、其他平台 provider；不把本机验收扩展为通用生产级沙箱。

**验收原则**：隔离本身、执行正确、渐进状态连续、体验质量、发布均是独立门禁。不能用 Node Worker 测试替代真实浏览器，不能用 sandbox-exec 计划替代实际隔离，不能用文件魔数正确替代点击回执，不能用模板验证替代开放代码安全。

## 1. 产品原则

BetterMe 是可持续学习的个人 Agent；Intelligent UI 是它的一等表达/互动/应用创建能力，不是另一个聊天机器人、不是专门的业务模板引擎。

- 用户意图产生合适的界面：直接文字、对比/图表、交互计算、教学模拟、可编辑工作台、完整微应用。普通问题不强制生成 UI。
- 模型负责内容正确、形式决策、布局和新增能力构思；Harness 负责授权、预算、验证、可靠回执和降级；宿主负责一致视觉、交互及跨端可用性。不按英语练习/某类示例写死路由。
- 既有 Agent Loop、账号身份、异步任务检查点、记忆、工具回执为唯一权威控制面；新 UI 层不另建对话历史、工具调度权或长期画像库。
- 同一 UI 协议适用于内置 OSAgent、Codex、Antigravity、OpenCode、Claude Code、Gemini CLI 等已适配 Agent；能力协商和模型路由独立。对于不支持某能力的 Agent，明确降级而非声明全支持。
- 对话中即时使用、持续编辑、跨轮保留、显式固定为个人微应用。设计系统可变换，业务逻辑和状态不随换肤重写。
- 不固定各层使用比例；选择能满足真实需求的最简单安全层。低风险本地交互零模型调用；复杂开放式生成由预算和证据决定。

## 2. 总体拓扑：统一控制面 + 多表达模式 + 双沙箱

```text
User / Chat / Agent collaboration
   |
Agent Host: Agent Loop + Harness + scoped data/Memory Gatekeeper
   |  Model adapters (agent × provider × model × effort)
   v
Presentation Coordinator
   | request contract / capability / budget / task identity
   | incremental parser + validation + compiler + artifact/version registry
   v
Presentation event journal / AG-UI + SSE  ->  native shell (Web / Electron)
   ^ signed owner/task/turn/sequence                  |
   | authenticated user actions/ack/approval           |
   |                                                  + L0 Markdown
   |                                                  + L1 A2UI / ReplyDocument
   |                                                  + L1.5 typed ViewIR
   |                                                     ↑ pure local patches
   |                                                     [Front sandbox: QuickJS Worker]
   |                                                  + L2 iframe / MCP App
   |                                                     [Front sandbox: visible isolated origin]
   |
   + [Backend SandboxProvider] allocate / run / compile / cancel / artifact / destroy
            pure QuickJS / local OS isolation / managed microVM (opt-in)
            -> approved immutable result/bundle or leased private preview route
            -> L1 data / L1.5 scoped input / L2 resource / MCP ui://
```

L0/L1/L1.5/L2 是呈现与交互策略，L3 是按需执行能力，不是第四套聊天前端。Backend 只计算、构建、运行和产出文件/数据；浏览器负责实际渲染。A2UI catalog 与 MCP Apps 互补；AG-UI/SSE 统一进度和回执信封，不替代 MCP App JSON-RPC bridge。用户动作不通过 SSE 反向写，使用既有认证 action RPC/POST。

## 3. 统一运行协议

在现有 `agent-contracts` / task journal / ReplyDocument / A2UI 适配器之上扩展，先抽共享类型和兼容 adapter，再逐步拆包，避免一次性引入平行 runtime。

### 3.1 Identity 与存储
- `RunScope`: ownerId, rootScopeKey, taskId, runId, turn, attemptId, lease epoch；拒绝旧 attempt、跨账号、取消后迟到。原任务状态、预算、授权保持权威。
- `SurfaceIdentity`: surfaceId, blockId, kind, schemaVersion, rendererVersion, catalogVersion, revision, candidateDigest, artifactHash。UI block/执行权限分开，artifactId/hash 不代表授权。
- `ArtifactManifest`: immutable accepted source/version, scoped data reference/digest, compiler/runtime/dependencies/lock integrity, UI catalog/schema, permissions requested vs effective, validation/probe receipts, lifecycle. 历史记录固定已接受版本；不能由新组件版本默默改历史。
- `UiSnapshot`: identity/revision/sequence + 用户状态及最小必要派生状态。临时候选仅内存，正式版本由 Host durable reply 对账后才沿用既有本机/账户策略保存。跨版本仅可信同语义 slot 迁移，失败保留最后已确认版本。
- `ActionReceipt`: actionId/opKey/attemptId, inputHash, effectClass(local computation, follow-up draft, tool read, write/external), state/sequence, observed outcome/error/cost。纯本地输入不伪造 Host 回执；外部副作用缺回执先对账而不是重发。

### 3.2 渐进式 UI 状态机
`declared -> partial_parsed -> verified -> local_ready -> committed`。分块标识、依赖 DAG、baseRevision/nextRevision、sequence、校验摘要。仅 complete closed block 或可原子校验的 patch 允许 local_ready；未验证源码不传公共流、不渲染为可点击对象。失败降级到最后有效块/文本，明确部分交付，禁止霸占其他块。进度帧不直接授权执行或持久化；Host 认证读取精确身份与 manifest。

Host 上游模型仍输出时可并发纯验证/编译；单个 closed program 单份受控预验，取消终止，final exact seal reuse，不给每个 token 发新模型。A2UI 解析器只发布完整依赖就绪的增量；后续 compiler 按 semantic structure 分段校验。前端同一会话持有 provisional controller，而非临时 React 组件；真实 commit/typing→静态切换只复用一次权威 GET。暂存草稿和 IME/caret 不因渲染变化丢失。新输入明确为未发送引导，实时 steer 独立协议；未经确认不自动发送。

恢复：SSE cursor + durable manifest/event log 回放，重连按 seq 去重，错误 base/version/hash 重新拉取权威快照。未提交临时候选失效不恢复“已就绪”。模型/工具请求未获最终回执不得重发。只有 Host 上次 running 检查点符合安全重试策略才续跑。

## 4. 前端沙箱与交互执行层

### 4.1 L1.5 无头逻辑运行时（当前先完成）
- 受控 program draft + typed layout/ViewIR + state/event reducer。真实代码只进 QuickJS guest，Worker 是可终止资源边界，不把 Worker 本身视作安全隔离。托管 JS 不得执行模型源码，guest 禁 DOM/network/storage/process/files/API keys; host bridge 只接受 schema 和不可变小数据。
- runtime 固定 release WASM/asset integrity/version，禁止加载模型给的外部脚本；worker per admitted artifact，独立 guest realm，每次 bounded heap/stack/deadline/output and event rate。Web/Electron 实际 CSP、WASM loading、资源出错 fail closed；不弱化主页面 CSP，不因本地失败偷偷回退到模型/Host action。
- 原生 React/A2UI catalog 渲染 typed nodes、styles tokens、SVG/Canvas 受控 geometry；局部联动计算、可播放/暂停/重置/参数变更、适量动画与 reduced-motion。后续 stable state slot 与 revision compiler；不把虚构规则当成真实语义评分。
- 纯 local actions: 用户显式交互立即运行，无额外 LLM/工具；向 Agent 发送仅明确“带入对话”或已授权 continuation。草稿/场景状态只按已提交用户策略存储。
- 不让模型构造任意 DOM/URL、直接事件函数传出、未授权 side effect。任何工具能力通过 action broker 单独批准。

### 4.2 L2 可见沙箱
- 首先复用 SandboxedAppHost 已审查 host，扩展为 artifact runtime + MCP Apps adapter。独立 origin、iframe sandbox、严格 CSP/permissions policy，无同源登录态、Electron preload/Node、直接读主页面或长期记忆，禁止任意外部请求。死循环与资源耗尽需独立进程/worker watchdog、限尺寸/速率、kill/restart。
- 纯模型 HTML/JS 由 isolated compiler 产生已核验包，内容与资源 URL 固定 hash，动态 preview 绑定短期 owner lease；不可公开无认证端口。
- 第三方 MCP Apps 走标准 ui:// resource 引用及 JSON-RPC AppBridge；消息源、握手 nonce、schema、capability allowlist、工具参数、权限、回执和速率验证。iframe 内发送请求不等于 Host 授权；同账号/同工具也要确认本任务权限。
- Web 与 Electron 统一原生 UI，移动端受能力与资源支持降级；未验沙箱不启用默认功能。

## 5. 后端 SandboxProvider 与编译服务

抽象一个 capability router，包装已有实际 provider（不重复实现），而不是先引入新供应商。纯计算 provider =现有QuickJS；本机 OS provider=当前 required-mode sandbox-exec（macOS）/bubblewrap（Linux）；云端更强隔离 provider=后续可选 Micro-VM/runtime。若指定隔离不可得必须拒绝，绝不 process fallback 当作安全沙箱。

```ts
interface SandboxProvider {
  capabilities(): SandboxCapabilities;
  allocate(request: ScopedSandboxRequest): Promise<SandboxLease>;
  run(lease: SandboxLease, command: ApprovedCommand): Promise<ExecutionReceipt>;
  cancel(lease: SandboxLease, attemptId: string): Promise<CancelReceipt>;
  readArtifact(lease: SandboxLease, artifactId: string): Promise<VerifiedArtifact>;
  snapshot?(lease: SandboxLease): Promise<SnapshotRef>;
  destroy(lease: SandboxLease): Promise<DestroyReceipt>;
}
```

输入：明确工作区副本、scope grant/最小只读数据、固定依赖仓库、命令预算、CPU/内存/磁盘/运行时间/并发限制。无用户home、宿主Docker socket、真实Git凭据或浏览器cookie；默认断网，获批 egress 经 broker，密钥保留在外层代理，仅特定域注入授权；防 DNS 重绑定/SSRF/元数据内网。禁止将模型输出作为未校验命令或路径。工具参数与执行回执分别记录操作 identity。

产物：纯 JSON/图片/SVG/HTML/bundle/log/测试证据，归属 immutable hash、路径遍历/链接/类型/大小/许可证检查，供 renderer 或 MCP resource。服务预览需要短期隔离域+代理，访问验证、过期/撤权立即关闭；后端训练/编译失败无自动多次调用。可验证 stop/destroy、去掉过期权限、恢复从可信 checkpoint，而不是继续跑僵尸进程。明确本机 macOS 实测仅小型命令；Linux/Windows/云端需各自实际隔离验收，Dock/MicroVM 安装或费用需单独授权。

## 6. Design Studio 与共享组件资产

不急于拆空 Monorepo 包，先抽独立契约和已验证资产，保留旧 renderer adapter：

| 包/模块 | 职责 |
|---|---|
| design-tokens | DTCG 语义 tokens/现有 CSS vars bridge，设计规范、日夜主题、密度、文字、运动；验证 alias、contrast、可访问性 |
| ui-primitives | 自持 shadcn/ui 源码，按现有依赖选择 Radix/Base UI，按钮/输入框/导航/菜单/弹窗等通用原语 |
| ui-blocks | 通用高表达力复合块，如比较矩阵、代码Diff、图表、编辑/参考素材、Stepper、时间轴、交互几何。无具体职业/学科模板 |
| catalog/adapters | 单一注册目录生成 A2UI schema、JSX/受控IR prop/event schema、原生 renderer、capability negotiation/version pin；旧 ReplyDocument 渐进迁移 |
| artifact/registry | 源码、build hash、license/lock/SBOM、测试与审批、版本、render target；独立发布只含通用资产 |
| Design Studio 微应用 | 风格工坊、组件工坊、沙箱孵化、并排模型对比、真实交互与视觉检测、批准采纳及版本回退 |

DESIGN.md -> 结构化 style constraints (token/property mapping)，只换主题不重写逻辑。模型根据任务选择组合甚至创造候选组件；组件逻辑生成与主题生成两轨分离。新候选在 L2 隔离预览或 L3 受控构建，Mock 数据充足且明确虚构，审查与 CI 通过后由用户明确采纳进 native registry；未经审查的生成代码绝不 import 主 bundle。选择性加载紧凑 catalog 示例和能力，减少模型负担。支持审美比较、视口、键盘、日夜、长文、loading/error/empty/disabled、RTL/reduced motion；可导出不带个人数据的通用组件包，公开 npm/Git 分开授权。

## 7. 个人 Agent、长期记忆与应用演化
- 主题/语言/密度/偏好为用户明确可编辑的设置和慢变记忆；任务技能/目标和证据归现有记忆层（按授权引用），禁止把 UI 虚构内容当用户事实。
- 交互事件只捕获必要、有价值的结果：“采纳反馈/完成并确认/收藏”，而非记录每次拖动和私有草稿。沙箱仅提出 memory proposal；Harness 校验范围、去重、确认敏感写入，用户可查询/删除/撤权。
- UI scope projector 最小授权数据，不传全档案/本地文件/密钥。外部模型/第三方 App 接收敏感资料须明确确认实际目的，不能凭“与职业相关”自行读取简历。
- 可塑 UI：任务 DataModel 与 View 分离；revision/语义slot、局部 patch、undo/redo、用户编辑优先；多轮需求逆转时旧界面标明陈旧，必要时保留原版对照。用户批准可 pin 成个人微应用，保留原版、主题可变而功能不变，后续 Agent 可调用它但仍须 capability/owner 校验。

## 8. 验收、可观测性与性能

以真实功能和界面结果为核心，不用模型自述设计推理、关键词/截图数量或 schema 合法性替代。按同题 live/真实模型、同题合成机制、回放三类严格区分。每个实验固定 Agent/provider/model/effort、任务和权限；不同 Agent 适配器必须共享关键 UI 合同和同一评价组。
- 性能：TTFT/首文本、首 validated block、首 usable、模型输出/推理统计（提供商说明）、编排/等待、async probe wall/与模型重叠、commit wait/最终seal、CSP/Worker cold/warm、DOM/paint/交互 p50/p95、失败/重试次数/耗时/原因与费用。时间重叠不能重复相加，不把合成快当真实商模提速；硬 deadline/idle/总预算分开，不盲调大。
- 内容/操作：准确性、真实语义、功能及边界、局部操作正确/可撤销、多轮 state consistency、无障碍/缩放/触屏/浅深色、键盘与输入焦点、设计质感。至少跨教学数学/科学、求职英语、工程、经济比较等不预设模板；独立 holdout，至少五轮变更与需求反转。
- 安全：guest 不可获得文件/环境/Socket、跨 owner/session/hash/attempt、CSP/资源请求/恶意明文/桥接参数、dead loop/内存/输出/并发、取消后无迟到写、任务断线恢复与外部请求幂等、OS read deny/write deny/网络 deny 正负对照；证据必须记录实际隔离 provider。
- 回归：真实 browser 100次局部交互应零模型/Host action、测延迟，跨预览→正式UI保持值、旧草稿/焦点/caret不变；权限变更即停止。具体延迟目标以真实基线确立，暂定互动本地 p95<100ms 目标，不宣传尚未测得的首屏3秒、总15秒。
- 交付：Web、macOS Electron、Windows、Linux CI 逐项证据；本地/远端区别；用户授权私人预览或独立部署，不在 Dot 临时环境声称稳定生产。日志中不公开私有 CoT 或用户资料。

## 9. 里程碑与可验收退出条件

| 阶段 | 交付 | 退出条件 |
|---|---|---|
| P0 双沙箱与渐进内核验收 | 真实 browser Worker、同 task exact commit；真实 Host SAS；macOS runner/资源限额 | 点击/状态/草稿/复原/CSP/取消负例实际 browser 回归；未通过保持dev；其他 OS单列 |
| P1 表达协议与高质量原生基础 | 单一 presentation coordinator、catalog/shared primitives & blocks、tokens bridge、按需能力描述 | 多域同题真实模型生成不同结构且满足语义/交互；原兼容协议无回归 |
| P2 真渐进式 compiler / 可塑 UI | validated atomic blocks、依赖/compact syntax、semantic slot、persist and replay | 乱序/重复/重启/多轮变更、撤销/主题切换及真实键盘/交互测量 |
| P3 Design Studio 产品 | 风格管理+通用组件孵化/compare/review+本地 registry | 新主题不破坏交互，用户可预览和回退；安全候选不能绕过审核 |
| P4 开放式微应用/MCP Apps/Backend Sandbox | capability broker、独立preview origin与租约、MCP ui://、本机OS provider接口 + 可选云隔离 | 真实前后端沙箱连接、授权与撤销、资源限制/秘密隔离/停止与恢复、攻击反例；未验证provider禁止启用 |
| P5 个性化、复用与端到端质量 | Memory proposals、长期可塑UI、个人微应用pin、组件库开源准备、模型×Agent矩阵 | 实际账号同步/记忆删除/撤权、同题独立bench、CI、部署与发布人工确认 |

可并行的设计资产与协议小切片只依赖已验原语，不等全部云沙箱上线；P0 未绿时不打开生产权限。当前应先完成修复后的真实 Browser 交接与安全负例，再按以上里程碑逐步构建，不能用此文档或已有固定模板宣称完整平台完成。

## 参考
- 本仓库 `progressive-genui-sandbox-roadmap-2026-12-24.md`、`intelligent-ui-headless-runtime-2026-12-24.md`、`design-studio-genui-platform-2026-12-24.md` 中已核实的技术资料和测试记录。
- OpenAI [Intelligent UI](https://openai.com/index/how-we-built-intelligent-ui/)，Google [A2UI](https://a2ui.org/)，[Generative UI 论文](https://arxiv.org/html/2604.09577v1)，[MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)，[Shopify Remote DOM](https://github.com/Shopify/remote-dom)，[Design Tokens](https://www.designtokens.org/tr/2025.10/format/)，[shadcn/ui](https://ui.shadcn.com/)。引用其公开机制和设计边界，不假定厂商闭源实现或性能。
