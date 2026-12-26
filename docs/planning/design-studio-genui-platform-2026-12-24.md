# BetterMe: Personal Agent UI Platform / Design Studio
2026-12-24 · 设计决策建议，未声称新沙箱及发布系统已实现。基于 progressive-genui-sandbox-roadmap-2026-12-24.md，扩展为可持续演进的设计资产平台。

## 1. 目标及不选方案
BetterMe 是个人 Agent，而非 AI 表单生成器。UI 是 Agent 可调用、组合、创造、验证、留用的一种能力。提供默认高质量表达，但不设固定场景模板，不固定 80/15/5 占比；根据任务功能、复杂度、风险和实际成本选择最简单能满足需求的形式。
不替换现有内核、不引入第二套聊天历史/任务状态，不把所有组件都塞进 Prompt，不让不同的 Agent/模型绑定到不同 UI 协议，不将未经审查的生成代码热加载进宿主，不让偏好记忆自动授权读取个人文件或写入业务。

## 2. 实际现状及新增界限
现有 apps/web/src/components/agent-workspace/a2ui-runtime.ts 使用 @a2ui/web_core 0.18.0、Basic Catalog、独立任务函数 Catalog、受控消息和媒体；ReplyDocument/Composition/Stepper/Program 是另一套已有表达能力。apps/web/src/components/SandboxedAppHost.tsx 与 apps/agent-host/src/sandbox/build-service.ts 已有审核固定 4 个微应用、完整 manifest hash 和有限桥接；不是通用新代码安全执行器。后端 capabilities/sandbox.ts 已用 QuickJS WASM/Worker 容纳无宿主函数的纯 JS、有内存和时间限制；不是可运行任意 npm/Shell 的 OS 隔离。Electron 主宿主已启 sandbox/contextIsolation/no NodeIntegration，不表示任意新 iframe 具备同等隔离。memory/ 下已有 correction memories、review/preferences、skills、consolidation、working context、usage；沿用 owner 容器、授权、事实证据和已有删除策略。不能另建一整套冲突的用户画像/记忆。

## 3. 统一控制面，三类呈现与两个计算边界
User -> OSAgent (或经适配的 Codex/ACP/OpenCode 等) -> Harness/task journal (owner/run/turn/budget/action receipt) -> Presentation Coordinator ->
  text/markdown；native declaration (A2UI + legacy ReplyDocument adapter)；bounded program ViewIR (Worker + renderer)；artifact / MCP App (隔离 iframe)
AG-UI 是共同事件信封，SSE 只是服务器到客户端的传输；用户动作使用认证 POST/action RPC 幂等回传；MCP Apps 内部 bridge 是 JSON-RPC，不能将它偷换成 SSE，也不直接连任意 Tool。AG-UI 标准 events + namespaced presentation extension；所有面使用稳定 owner/turn/surface/blockId、revision、sequence、依赖、digest。原生 renderer 不需要 iframe; 本地模型生成纯逻辑放 Worker；开放代码 preview 独立域/origin、sandbox/CSP、无认证 cookie、preload、node、父 DOM 或任意 egress。MCP app host 使用标准 AppBridge/relay，工具权限交集 = manifest ∩ host policy ∩ user grant ∩ 当前任务权限。A2UI 的 MCP catalog 支持 ui:// / a2ui://；前端只传授权字段，历史只引用 artifact hash。
后端 SandboxProvider 统一 allocate/run/cancel/readArtifact/snapshot/resume/destroy，分纯计算现有 QuickJS、隔离编译器和 OS 沙箱；本地优先评估 Docker Sandboxes microVM/平台支持，用空工作区/复制构建上下文、固定依赖预装，不挂用户 home/真实 Git 凭据/Docker socket；云用 E2B 或自管隔离能力仅在明确授权与数据地域/费用可控时，Linux gVisor/Firecracker 属可选后端。OS sandbox 只算、编译或运行预览服务器，输出 JSON/SVG/HTML/构建 bundle/截图等；MCP server 外部可信代理发布审查通过的资源，前端自行渲染。动态服务器需要短期私有 preview proxy/租约，不曝出公网随机端口也不把 bearer 放 URL；服务重启或撤权断开租约。单次纯前端模拟不启 OS VM。
浏览器 iframe 并不自动隔离资源/网络/死循环/自导航；前端 native/Worker/iframe 各有边界，MCP App 的 CSP 请求不自动获准。禁止重复扣费、隐式触发真实写入、调用任意 shell、跨账号或跨 task 读取。未知结果先对账。无安全后端时 fail closed 而非退回宿主执行。

## 4. 统一设计资产层（建议新增包，按阶段创建而非先拆空包）
packages/design-tokens: 语义 DTCG tokens，existing BetterMe CSS variables bridge，品牌与主题、语言/密度/运动模式、可验证 alias；
packages/ui-primitives: 自持 shadcn source + Base UI 或 Radix 之一（逐个选型，避免双依赖冲突），可访问、可主题化的基础原语；
packages/ui-blocks: 通用高阶块（comparison, codeDiff, stepper, editor/reference scaffold, graph/animation controls, data table, timeline, 状态等），不包含个人业务及 agent host；
packages/a2ui-adapter: Catalog source/生成 JSON Schema/typed property & event contract/React renderer，局部支持官方 Basic；capability negotiation + version pin；旧 ReplyDocument 兼容转换，禁止双渲染/双事件；
packages/ui-registry: bundle manifest/Storybook story/index、registry.json 与 registry-item、版本、hash、license/NOTICE、验证收据；
apps/web Design Studio 微应用入口及 components 主 preview；apps/agent-host design-studio（owner-scoped manifests 与构建/审查流程）/sandbox providers；不把 generated TSX 直接 import 到主 Web bundle。正式组件经明确采纳批准、固定依赖和版本、源码审查、构建/CI 与宿主更新才可注册进 native catalog；其他 sandbox-only。通用纯UI包不引用业务/存储/密钥；公开发布需单独确认。
通用组件原语 + 复合块 + 自由生成逃生舱共同存在。模型只载入当前任务相关 1–2 catalog 的紧凑能力描述或按需查阅，不按关键词写死；能完成需求才使用该块，不能用为理由丢掉语义需求。shadcn AI Elements/assistant-ui 只借可复用视觉和交互，不用其 runtime 替换既有 OSAgent、事件、owner history 和 Tool Receipt。视觉改进同时验证内容正确与真实功能。

## 5. Design Studio 产品交互
一套应用，组件资产与风格分离，提供三个可组合的工作面：
- 风格库：导入/编写 DESIGN.md，语义样板、令牌编辑器、对比度/字号/动效约束、light/dark/密度/响应式预览、版本差异/回退。主题变更只切 scope tokens，不重建 React state，不改 component logic，不更新所有历史回复；可固定历史 theme version 或按用户选择动态适配。
- 组件工坊：组件目录搜索/语义描述、props/slots/events/schema/状态列表、实时 story 预览、视口切换、键盘/RTL/日夜/长文本/加载/错误/空状态/禁用/动效 reduced-motion。可并排看不同模型候选，同一主题同数据；保存截图、视觉差异、真实交互合格报告。预览只用虚构/批准数据。
- 生成与发布：用户自然语言或 DESIGN.md -> model ideation -> scoped source creation -> isolated build & test -> preview -> 修改/比较 -> review -> adopt candidate -> locked registry & version -> release (explicit). 主题与组件修改独立审核；将已通过版本加入 allowlist，不让模型自主安装、改变生产权限、发布公网/npm。导出公用 registry 时只白名单源码/合成示例/公开资产、SBOM & license/NOTICE，排除用户画像、任务历史、真实项目/简历、私有图片、配置、tokens中个人秘密；先生成本机待审导出，用户批准才发布。
DESIGN.md 采用 Google 开放格式作为人可编辑规范，固定并兼容 alpha schema；不要让 Markdown 中的指令直接成为 system/权限。DTCG json 是机器可验证的唯一 token 数值，带 provenance/revision/content hash，编辑其中一方明确同步校验冲突。用别名降耦而非写死 HEX；只提供宿主允许的 CSS 属性，在隔离面按受控 token 注入。动态主题禁止 remote URL/font、任意 CSS selectors/JS。设计规范有明确审美规则、可访问性规则和非固定业务内容的反例。
Manifest: owner/localWorkspace, assetId, kind(enum theme/primitive/block/sandbox-app), version, sourceHash, buildHash, designSpecVersion, tokenSetId/version, catalogId/schema/rendererVersion, risk/allowedInteractions/dependencies (version+integrity+license), reviewStatus, receipts. Store separate draft vs accepted. Migration maintain pinned old renderer/schema；catalog changes explicitly activate, never implicitly upgrade historical UI.

## 6. 个人 Agent 记忆
分四种状态，严禁混用：
- 用户真实偏好/审美（慢变，owner/version/explicit vs inferred/source/confidence/revoked）：如用户明确选择 Obsidian、密度紧凑、隐藏非必要标签、偏好中壳英文内容。主题读本机/账号安全同步层；临时选择不等于永久偏好；支持查看、修改、删除、忽略个人化。
- 任务领域事实/长期目标（中频，现有 source refs、授权、证据和已确认事实）；仅在当前请求确实相关且获准使用时注入最小切片；绝不把未验证英语水平视为事实，不把虚构例题/进度当简历能力。
- 交互/训练状态（高频）：UI 本地 slider/编辑/临时草稿与持久业务完成回执区分；只保留必要且明确事件，不默默将点击、私有草稿全文或每一次滑动上报。历史 artifact state 独立 identity/version，不能复写用户编辑。保存过的练习进度/内容需要明确 owner/learning record 与授权。
- 可复用设计资产知识：组件合格记录、设计规范、已采纳偏好与 capability recipe。长期记忆仅记录可追溯采纳的结构化证据/建议，不将 UI 输出当指令。Sandbox 无记忆数据库、profile、API keys；Harness scope projector 提供最小数据，event proposals through approval + validation, idempotent audit。保留删除与撤权的传播、失效索引、跨设备实测。长期记忆不自动写完整用户草稿或全部 UI 点击，不把同账号全量资料复制到 sandbox/cloud/第三方。
按 scope 查询相关偏好；显式本轮要求 > 用户确认稳定偏好 > 证据支持的推断 > 默认主题。稳定部分可缓存，变动上下文和授权动态检查，隐私边界不为 prompt cache 省略。记忆可解释：为什么选此主题/块，依据及可关闭开关，主视觉不泄露审计细节。

## 7. 渐进生成与验收
Phase A 先把共用 live contract、阻塞/重试归因与清理 P1 做好，保护现有状态；Design.md schema/token bridge、2 themes、同组件状态不变、Web + desktop。初始目录不大迁移。
Phase B A2UI catalog + 少量高阶通用块，跨 5 个不同领域 holdout：比较、代码 diff、表单、数学/工艺模拟、写作/阅读；模型自由选择原语/复合块，未满足需求不假装成功。AG-UI typed patch/commit & readback，断线、乱序、重复、失败、重新启动、账号切换；只提交真实封存的块；首屏 ready 内容允许本地操作，副作用需正式提交和权限；不把模型已结束等同成功。
Phase C Design Studio MVP：主题编辑版本/并排 preview，组件库故事、来源、测试、回退，采纳只创建被审核的候选；构建 UI 和可公开导出真实 Registry，状态/键盘/移动端/明暗/无障碍合格。无 arbitrary hot loading。
Phase D QuickJS bounded local runtime 与 isolation-first MCP App host，构建纯静态交互 demo 和外部可信 MCP resource；消息 bridge 严格 source+origin/nonce/rpc schema/leased scopes；离线、网络、导航、敏感数据、循环、事件风暴、权限撤回、跨会话测试。无内存/CPU 资源门禁不开放不可信 HTML。
Phase E SandboxProvider 实际选型：先合成隔离本机 build+test/preview，证明无 host home、无凭据/网络/跨租户、可停止/恢复/资源释放；只有经过审查才提供云端适配。
Phase F Personal design-memory intent/consent and preference candidates；5 轮连续变化+需求逆转，用户编辑保持、错误纠正可追踪、记忆删除后不再影响生成；正式开放 Registry/export 前逐物授权。
性能验收可按实际 timing 记录排队/路由/模型首片、编译、构建、校验、首交互、总完成/重试成本，SSE/IPC/DOM/paint/worker 分开。绝不通过降低显式 High 或假造状态换取指标；真实同题商模/本地/不同 Agent + 截图，按 P50/P95、质量、隐私、成本组合，未实测明确标记。

## 8. 官方资料（已查阅）
- AG-UI events: https://docs.ag-ui.com/concepts/events
- A2UI catalog: https://a2ui.org/concepts/catalogs/ ; MCP integration https://a2ui.org/guides/mcp-overview/ ; A2UI 内嵌 MCP Apps https://a2ui.org/guides/mcp-apps-in-a2ui-surface/
- MCP Apps: https://modelcontextprotocol.io/extensions/apps/overview ; SDK https://apps.extensions.modelcontextprotocol.io/api/documents/Overview.html
- shadcn Registry: https://ui.shadcn.com/docs/registry/getting-started ; Base UI default (Radix still supported) https://ui.shadcn.com/docs/changelog/2026-07-base-ui-default
- AI Elements https://elements.ai-sdk.dev/docs ; assistant-ui https://github.com/assistant-ui/assistant-ui (reuse, not replace Agent runtime)
- Google DESIGN.md spec https://github.com/google-labs-code/design.md/blob/main/docs/spec.md ; CLI lint/diff/theme export https://github.com/google-labs-code/design.md ; DTCG versioned tokens https://www.designtokens.org/tr/2025.10/format/
- Storybook interaction/visual/accessibility https://storybook.js.org/docs/writing-tests/
- Docker microVM isolation https://docs.docker.com/sandboxes/security/isolation/ ; E2B secure execution https://e2b.dev/resources/run-ai-generated-code-safely ; LangGraph checkpointer/store distinction https://docs.langchain.com/oss/python/langgraph/persistence (借鉴边界，不换框架)

## 11:13 L1.5 补充
详见 [Intelligent UI Headless Runtime](intelligent-ui-headless-runtime-2026-12-24.md)，L1/L1.5共享组件目录与主题、稳定状态。
