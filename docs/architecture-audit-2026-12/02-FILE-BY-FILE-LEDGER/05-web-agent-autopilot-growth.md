# 05 — Web Agent / Autopilot / Growth / Career UI & Tests 逐文件架构与代码审计台账

- **审计角色**：`audit-web-agent`
- **对应清单分片**：`_manifest.json` -> `shards["audit-web-agent"]`（共 **264** 个文件，**73,472** 行）
- **评估标尺**：面向**开源级通用桌面 Agent OS（General Desktop Agent OS）**产品标准——剥离硬编码单用户/纯求职耦合、收口跨代际重复 Agent 表面、消除状态竞态与性能瓶颈、重构扁平化 `apps/web/src/components/` 目录、拆分 `>=600` 行巨石文件。
- **使用状态定义（经全仓 `apps/web` 运行时导入图与 `grep` 核实）**：
  - `ACTIVE`：经 `main.tsx` 运行时导入链可达且存在有效界面入口。
  - `LEGACY_DUPLICATE`：仍在构建图/入口可达，但与新一代工作台/组件存在明显职责重叠或历史演进双轨并存，应合并或下线。
  - `UNUSED`：全仓 `apps/web/src` 零运行时调用（或存在死分支不可达）。

---

## Batch 1 阶段总结：Agent Workspace、Agent Companion 与 Sidebar 门户层（17 文件，10,621 行）

### 1. 跨代际重复 Agent 表面与耦合诊断
1. **双聊天引擎严重割裂（`AgentWorkspace.tsx` 3,081 行 vs `AgentCompanion.tsx` 1,960 行）**：
   - 两个巨型组件各自独立维护 `sendAgentChat` 生命周期、`AbortController`、暂停任务（`pauseAgentChatTask`）、`AgentExecutionVisualizer` 实时流状态、`AgentSpeechControl`、`AgentReplyMeta`、`AgentMarkdownRenderer`、`AgentReplyActionsCard`、`StrategyBriefingCanvas`、图片上传与额度切换（`QuotaAccountSwitchBar`）。
   - 能力却互相残缺：`AgentWorkspace` 有消息列表窗口化（`DEFAULT_VISIBLE_CHAT_MESSAGES = 24`）和 `memo(AdvisorChatMessageRow)`，但缺少语音输入（`AgentVoiceInput`）、`ResumeRefactorCanvas`、`ProactiveImportIntakeCard` 及共享记忆接入；`AgentCompanion` 具备这些特性，却没有任何消息虚拟化/分页和行级 `memo`，在打字机动画（每 12–24ms 触发重渲染）和输入框每次按键时全量重渲整条消息流。
2. **信任边界与事实核验不一致**：
   - 同样处理 `resume_proposal` 写回，`AgentWorkspace.tsx:735-736` 严格校验 `shareResumeForEditing && action.sourceVerified && findResumeContextSource(...) === action.originalText` 并用 `try/catch` 包裹；而 `AgentCompanion.tsx:976-991` **跳过 `action.sourceVerified` 和 `shareResumeContext` 检查**，且调用 `await onApplyResumeProposal(...)` 缺少 `try/catch`，一旦抛错 UI 将永久卡死在 `saving`。
3. **硬编码创始人个人求职画像污染通用 Agent OS 画布**：
   - `StrategyBriefingCanvas.tsx:266` 直接硬编码 `onOpenJobSearch("上海 外企 不出差 全栈 .NET React Vue")`，且 `StrategyBriefingCanvas.tsx:82,274,288,298,406,440` 全文写死“上海外企岗”“2 页英文版”“去现场化”“4 段外企面试必背英文逐字稿”，严重违背开源通用 Agent OS 原则。
4. **跨模块 Portal 隐式耦合与上下文广播风暴**：
   - `AgentSidebar.tsx:151,208-211,271` 将 `slots`（DOM 引用字典）放在 `AgentSidebarContext` 的 React `state` 中，并注入到 16 个源码组件。任何 `Slot` 挂载/卸载（包括 `DesktopSettings.tsx:614` 中挂载的 `AgentSettingsPanel`）都会刷新整个 Context 值并触发全树消费端重渲染。
5. **跨消息状态串扰与 UI 死锁 Bug**：
   - `AgentWorkspace.tsx:312` 传给 `AgentReplyActionsCard` 的 `copiedId` 为 `isCopied ? msg.id : null`，但 `AgentReplyActionsCard.tsx:316,400,471` 使用无消息前缀的 `card-${aIdx}` / `badge-${aIdx}` / `briefing-md-${aIdx}`，导致在 `AgentWorkspace` 中操作卡片的“已复制”状态**永远无法点亮**，而在 `AgentCompanion.tsx:1443` 中点击某条消息的复制会同时点亮所有消息对应下标的卡片。
   - `proactive-intake.css`（818 行）仅由 `ProactiveImportIntakeCard.tsx:25` 导入，却承载了 `AgentWorkflowStepper.tsx`（始终渲染）和 `AgentCompanion.tsx:1897,1926`（`.companion-canvas-backdrop`）的样式，形成隐式副作用依赖。

### 2. Batch 1 目标目录重构规划（面向通用 Agent OS）
将当前扁平堆叠的 `apps/web/src/components/Agent*.tsx` 与 `agent-workspace/*` 拆分为**通用 OS 聊天/工作台内核**与**可插拔 Career 域插件**：
- `apps/web/src/os/agent-shell/`：`AgentSidebarProvider`、`AgentPortalRegistry`（改用订阅 store 代替全量 Context）、`useAgentSidebarResize`
- `apps/web/src/os/chat-engine/`：统一 `useAgentChatSession`、`AgentMessageList`（虚拟化 + `memo`）、`AgentComposerDeck`、`ClarificationBundleCard`、`GenericActionCardRegistry`、`GenericBriefingCanvas`
- `apps/web/src/domains/career/advisor/`：仅保留求职域特化面板（`JobSetupForm`、`JobFitAnalyticsHeader`、`JobProposalList`、`JobDetailsView`、`ProactiveResumeIntakeCard`、`ResumeWorkflowStepper`、`CareerActionCardRenderers`）

---

### Batch 1 逐文件审计台账（File-by-File Ledger）

#### 1. `apps/web/src/components/AgentWorkspace.tsx`
- **行数**：3,081 行
- **职责**：全屏 AI 职业顾问超级工作台，集成了 JD 录入/链接与浏览器抓取、双栏可拖拽布局、JD-简历匹配提案审阅与写回、Copilot 对话流、策略简报画布，以及内嵌路由切换到 `CareerCoachWorkspace`、`CareerTaskPanel`、`MockInterviewPanel`、`AgentExternalHandoff`、`RequirementEvidencePanel`。
- **使用状态**：`ACTIVE`（由 `apps/web/src/app-shell/workspace-preload.ts` 懒加载，`App.tsx:1760` 挂载；10 个测试文件引用），同时与 `AgentCompanion.tsx` 和 `CareerCoachWorkspace.tsx` 存在**严重功能重叠（部分职责属于 `LEGACY_DUPLICATE`）**。
- **巨石文件拆分方案（>=600 行，当前 3,081 行 -> 目标单文件 <=350 行）**：
  1. `domains/career/advisor/useJobLinkIntake.ts`（抽取 L463-480, L778-788, L968-1108：链接/浏览器抓取、模型元数据提取与恢复状态机）
  2. `domains/career/advisor/useBrowserExtensionSync.ts`（抽取 L790-895：`/api/jd/sync-extension` 轮询与草稿回滚）
  3. `domains/career/advisor/useJdMatchingFlow.ts`（抽取 L575-612, L1119-1240, L1443-1587：匹配请求、`decisions`、统计与提案应用）
  4. `domains/career/advisor/AdvisorJobSetupPane.tsx`（抽取 L1770-2263 及右侧 setup 摘要 L2896-3009，并将 L929-957 和 L1831-1836 重复的两套示例 JD 合并为外部常量配置）
  5. `os/chat-engine/useAgentChatSession.ts` + `AdvisorChatPane.tsx`（抽取 L145-335, L614-753, L1242-1440, L2422-2788：与 `AgentCompanion` 复用同一套聊天内核与 Composer）
  6. `domains/career/advisor/useSplitPaneResize.ts`（抽取 L509-570, L2815-2867）
  7. `AgentWorkspace.tsx` 瘦身为 <=220 行的顶层编排壳。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 布局与状态不一致】L525 vs L1763, L2871**：计算了 `displaySplitPercent`（Setup 模式默认 65%，非 Setup 46%）用于 CSS 变量（L1756）与 ARIA/Tooltip（L2824, L2864），但左右两栏内联 `style.width`（L1763, L2871）却错误使用了 `splitPercent`（46%），导致 Setup 模式下实际宽度与拖拽提示数值脱节；且 `window.innerWidth >= 1024` 在 render 期直接读取、无 `resize` 订阅，跨 1024px 缩放窗口时宽度样式卡死。
  2. **【P1 拖拽保存陈旧闭包】L536, L540-556**：`splitDragRef.current.percent` 在 `pointerdown` 初始化后从未在 `handleSplitPointerMove` 更新，而 `handleSplitPointerUp`（L555）将可能滞后的 React 状态 `splitPercent` 写入存储。
  3. **【P1 多账号存储越界】L514, L523, L555, L568, L2831**：直接使用全局 `localStorage` 而非 `privateStorage`（对比 `AgentSidebar.tsx:11`），在多账号切换时泄漏/覆盖分栏宽度偏好。
  4. **【P1 复制反馈永久失效】L312**：传给 `AgentReplyActionsCard` 的 `copiedId={isCopied ? msg.id : null}` 永远无法匹配 `AgentReplyActionsCard` 发出的 `card-${aIdx}` / `badge-${aIdx}` / `briefing-md-${aIdx}`，导致工作台内动作卡片的“已复制”状态永远不显示；且 L1439 的 `setTimeout(() => setCopiedId(null), 2000)` 无卸载清理与防抖覆盖，连续复制会提前清除第二次的提示。
  5. **【P1 KeepAlive 失效导致状态丢失】L1699-1705**：当 `active === false` 时提前 return 仅保留 `careerCoachPanel` 的骨架，强行卸载双栏对话、`MockInterviewPanel`、`CareerTaskPanel` 与 `AgentExternalHandoff`，使外层 `App.tsx:1754` 的 `<KeepAliveSlot>` 形同虚设，切页再返回丢失滚动位、未持久化的 `resumeProposalStates` 和 `submittedClarifications`。
  6. **【P2 竞态/卸载语义瑕疵】L579-582**：`useLayoutEffect` 依赖 `[jobKey, matchKey, active]`，当 `active` 变为 `false` 时先 cleanup 设 `mounted = false` 又立刻重跑设回 `mounted = true`，语义与实际是否激活不符。
  7. **【P2 伪造延迟弹窗】L1489-1513**：`onApplyToResume(...)` 在 L1489 已同步完成写操作，随后 L1496-1513 用 400/800/1200ms 定时器播放三步假进度遮罩，阻塞用户交互 1.2 秒且无意义。
  8. **【P2 硬编码领域示例重复】L929-957 与 L1830-1837**：两处内联硬编码中文求职示例 JD，其中 L1831-1836 未走 `SAMPLE_JOBS` 常量定义。
- **更优替代方案**：通过 CSS Grid + CSS 变量 `--advisor-left` + `@media (min-width: 1024px)` 实现响应式分栏（彻底移除 render 期 `window.innerWidth` 读取）；聊天流抽离为通用 `AgentChatPane`，领域插件以 Slot/Adapter 注入。

#### 2. `apps/web/src/components/AgentCompanion.tsx`
- **行数**：1,960 行
- **职责**：侧边栏/悬浮球式全局 Agent 伴侣控制台，承载自由对话、本地运行时健康探测、`OneOffAgentTask`、简历导入后主动初诊（`ProactiveImportIntakeCard` + `AgentWorkflowStepper`）、语音输入（`AgentVoiceInput`）、共享记忆授权、存储冲突/任务恢复横幅，以及 `ResumeRefactorCanvas` / `StrategyBriefingCanvas` 模态门户。
- **使用状态**：`ACTIVE`（由 `GlobalWorkspaceOverlays.tsx` 挂载并经 `AgentSurface` 门户至 `AgentSidebar` 与 `DesktopSettings`；14 个测试文件引用），与 `AgentWorkspace.tsx` 的对话内核属于**高度重复双轨（`LEGACY_DUPLICATE` 特征明显）**。
- **巨石文件拆分方案（>=600 行，当前 1,960 行 -> 目标单文件 <=320 行）**：
  1. `os/agent-shell/LocalRuntimeStatusDrawer.tsx`（抽取 L136-183, L327-334, L561-615, L1184-1291：Provider 探测与本机运行时卡片）
  2. `os/chat-engine/AgentTypewriterMessage.tsx`（抽取 L185-282：Markdown 预览剥离与打字机组件）
  3. `os/chat-engine/AgentStorageAndTaskBanner.tsx`（抽取 L293-307, L406-465, L856-951, L1580-1792：CAS 存储冲突与任务同步/恢复横幅）
  4. `domains/career/companion/CompanionResumeWorkflow.tsx`（抽取 L468-474, L496-511, L953-1082, L1344-1383, L1895-1957：求职导入初诊、四阶段进度轨、Refactor/Briefing 弹窗）
  5. `AgentCompanion.tsx` 复用 `os/chat-engine/useAgentChatSession` 与 `AgentComposerDeck`，瘦身至 <=260 行。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P0 后台常驻轮询耗电/IPC 风暴】L589-593**：`window.setInterval(() => void refresh(), 30_000)` 无条件运行，不检查 `open`、不检查 `document.visibilityState`，且违背 `App.tsx:1512` `deferInitialProbe` 初衷——一旦浮层首次挂载，即使侧边栏关闭或窗口隐藏仍永不停歇地每 30 秒扫描本机 Agent Host。
  2. **【P0 安全/信任边界缺口与未捕获异常卡死】L976-1003**：`handleDecideCompanionProposal` 未校验 `action.sourceVerified` 或 `shareResumeContext`（对比 `AgentWorkspace.tsx:735-736`），且 `await onApplyResumeProposal(...)`（L984）没有 `try/catch`；一旦写回抛异常，按钮与卡片永久停留在 `"saving"` 状态并产生 Unhandled Rejection。
  3. **【P1 误清空用户草稿图片】L673-677 vs L741**：用户带着未发送的 `chatAttachments` 点击快捷指令/澄清卡（传入 `customPrompt`）时，L620 正确忽略了附件不发送，但 L741 在收到回复后**无条件执行 `setChatAttachments([])`**，直接静默销毁用户草稿中的待发图片；并且正常带图发送时 L673-677 清空了文字和引用却未同步清空附件，造成发送期间 UI 状态分裂。
  4. **【P1 图片读取并发竞态与卸载后 setState】L1107-1129**：`handleAddChatImages` 缺少并发锁（连续粘贴/选择图片可突破 `MAX_CHAT_IMAGES = 3`）和挂载状态守卫。
  5. **【P1 长对话重渲染性能退化】L1384-1475**：未使用消息分页/虚拟化，也未用 `React.memo` 包裹消息行；每次输入框 `chatDraft` 击键、语音波形更新、执行态事件或 `AgentCompanionReply` 打字机每 12–24ms 步进（L253-267）都会触发全部历史消息的 `AgentMarkdownRenderer` 重算。
  6. **【P1 跨消息 `copiedId` 碰撞】L1443-1448**：复用无 `msgId` 前缀的 action copy id（`card-0`），且 L1447、L1915、L1943 三处 `window.setTimeout` 均无卸载清理。
  7. **【P2 打字机正则预览截断瑕疵】L201-215**：`toTypewriterPreview` 用正则剥离 Markdown 表格/代码块后展示纯文本，结束后瞬间切换为 `AgentMarkdownRenderer` 造成明显布局跳动（CLS）。
- **更优替代方案**：仅在 `open && toolsExpanded && document.visibilityState === "visible"` 时按需触发/轮询 `refresh()`；将聊天流统一至 `os/chat-engine` 并使用真流式 SSE 增量渲染取代假打字机定时器。

#### 3. `apps/web/src/components/AgentSidebar.tsx`
- **行数**：546 行
- **职责**：提供 `AgentSidebarProvider`、`AgentSurface`（React Portal 分发器）、`AgentSettingsPanel`（供 `DesktopSettings.tsx:614` 挂载），管理全局右侧 Agent 抽屉的开关、拖拽调宽/吸附 HUD、响应式遮罩（`coversApp`）、三页签（伴写对话/共识与进度/模型与工具）及引导教程状态机。
- **使用状态**：`ACTIVE`（核心跨页壳层，被 16 个源码文件及 10 个测试文件导入）。
- **目录重构规划**：迁至 `apps/web/src/os/agent-shell/AgentSidebarProvider.tsx`，并将 `AgentSettingsPanel`（L81-103）与拖拽调节钩子（L26-71, L274-454）拆为独立模块 `useAgentSidebarResize.ts` 与 `AgentSettingsSurface.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 全树重渲染放大器】L151, L208-211, L271**：`slots`（DOM 节点字典）与高频变化状态（`open`, `tab`, `conversation`, `taskState`）塞进同一个 `Context.Provider value`；每次 `Slot` 注册或 `taskState` 变更都会令 16 个消费模块（含 `App.tsx` 顶层包装组件）无差别重渲染。
  2. **【P1 切换工作区后阅读工具偏好陈旧】L177-178**：`readerRuntime` 仅在初次挂载通过 `useState(() => localStorage.getItem(readerKey))` 读取；当 `snapshot?.data.workspaceKey` 变化（切换文档/账号）时 `readerKey` 改变但 `readerRuntime` 不会重新同步。
  3. **【P2 渲染期直接读 `window.innerWidth`】L532**：`!(typeof window !== "undefined" && window.innerWidth > 0 && window.innerWidth <= 640)` 未用 `matchMedia` 状态订阅，窄屏（`<=540px` 触发 `maxWidth` 下限 280px 后）缩放时可能不触发重渲染。
  4. **【P2 全局窗口属性污染】L86-94**：`AgentSettingsPanel` 通过 `window.__bettermeAgentSettingsActive` 全局变量 + `CustomEvent` 通信，测试隔离性差，易在多实例渲染下相互踩踏。
  5. **【P2 领域硬编码耦合】L503**：侧边栏顶层对话切换按钮写死职业域概念“当前经历 (`writing`) / 岗位任务 (`task`) / 自由对话 (`companion`)”，应改为通用 OS 的可扩展 Surface Registry（由注册的域插件声明会话槽位）。
- **更优替代方案**：将 `slots` 移至 `useSyncExternalStore` 驱动的轻量 Portal 注册表，使非目标插槽的消费者零重渲染；通过 `useEffect` 监听 `readerKey` 同步 `readerRuntime`。

#### 4. `apps/web/src/components/agent-sidebar-context.ts`
- **行数**：40 行
- **职责**：定义 `AgentSidebarContext`、`useAgentSidebar` 及侧边栏 Tab/Conversation/Surface 类型契约。
- **使用状态**：`ACTIVE`（被 `AgentSidebar.tsx`、`FirstRunGuide.tsx`、`DesktopShell.tsx` 导入）。
- **目录重构规划**：迁入 `apps/web/src/os/agent-shell/sidebar-context.ts`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 领域类型反向侵入 OS 壳层】L2-3, L8-13, L35-36**：OS 级侧边栏上下文直接强依赖 `@better-me/agent-contracts` 的 `CareerTask`、`CareerWritingFocus` 以及 `job: { title, company, description }` 字段，导致桌面外壳无法脱离求职域独立复用。
- **更优替代方案**：将 `AgentSidebarConversation`、`AgentSidebarTaskRequest`、`taskState` 泛化为 `{ id: string; domain: string; payload: unknown; status: AgentTaskStatus }`，职业域以类型扩展模块注册。

#### 5. `apps/web/src/components/agent-workspace/AgentActiveJobHeader.tsx`
- **行数**：104 行
- **职责**：在 `AgentWorkspace` 左侧栏顶部展示当前绑定的目标岗位标题、公司、地点、薪资、安全外链与编辑/收藏按钮。
- **使用状态**：`ACTIVE`（由 `AgentWorkspace.tsx:2344` 渲染）。
- **目录重构规划**：迁至 `apps/web/src/domains/career/advisor/JobContextHeader.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P3 首字头像硬编码中文回退】L33**：`(jobView.company || jobView.title || "岗").slice(0, 1)` 在英文界面下回退字符仍为中文 `"岗"`，且对 Emoji/代理对使用 `.slice(0, 1)` 会截断出乱码半字符（应使用 `Array.from(...)[0]`）。
  2. **【P3 样式碎片化】L27-99**：全量手写 `isDark ? ... : ...` Tailwind 字符串，绕过设计系统 CSS 变量令牌。
- **更优替代方案**：抽象为通用 `ContextEntityHeader`（支持任意绑定上下文对象如 Job/Repo/Doc）并使用语义设计令牌。

#### 6. `apps/web/src/components/agent-workspace/AgentApplyModal.tsx`
- **行数**：94 行
- **职责**：`AgentWorkspace` 应用提案到定制简历时展示的三步全屏过渡遮罩弹窗。
- **使用状态**：`ACTIVE`（由 `AgentWorkspace.tsx:3070` 渲染；实际仅用于配合 L1496-1513 的 1.2 秒人造定时动画）。
- **目录重构规划**：随 `AgentWorkspace` 假延迟逻辑移除而**下线删除**，或降级为轻量 Toast 通知。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 缺失无障碍弹窗语义与层级冲突】L31**：全屏遮罩缺少 `role="dialog"`、`aria-modal="true"`、`aria-live="polite"` 与焦点锁定；且 `z-50` 低于 `proactive-intake.css:724` 的 `z-index: 110` 和桌面窗口层，存在被遮挡风险。
  2. **【P2 无意义的表演式等待】L44, L58-89**：由 `AgentWorkspace.tsx:1489` 已同步写完数据后才播放 1.2s 动画，`Sparkles` 图标直接套用 `animate-spin` 旋转且未适配 `motion-reduce:animate-none`。
- **更优替代方案**：移除全屏阻塞遮罩，改为执行后即刻展示非阻塞 Toast + 跳转高亮定位。

#### 7. `apps/web/src/components/agent-workspace/AgentEmptyPromptCards.tsx`
- **行数**：162 行
- **职责**：在 `AgentWorkspace` 对话为空时，按 `global` 或 `job` 模式渲染个性化问候语和快捷起始提示按钮。
- **使用状态**：`ACTIVE`（由 `AgentWorkspace.tsx:2500` 渲染）。
- **目录重构规划**：迁至 `apps/web/src/domains/career/advisor/CareerEmptyPromptCards.tsx`，并抽离通用 `os/chat-engine/ChatEmptyState.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 英文模式发送硬编码中文提示词】L125, L152**：当用户切换英文界面时，按钮文案走 `t("查公司", "Company")` 与 `t("面试防守", "Defense")`，但点击后传给 `onSendMessage` 的提示词却硬编码为纯中文（L125 `帮我深入调研...`、L152 `针对本岗位任职要求...`），未包裹 `t(...)`。
  2. **【P3 未使用的 `isDark` Prop】L9, L17**：接口声明必需 `isDark: boolean`，组件实现中完全未解构使用。
  3. **【P3 问候语逻辑与 `AgentCompanion` 重复】L24-28 vs `AgentCompanion.tsx:1477-1486`**：两处复制粘贴相同的 `currentPrincipal()` 过滤正则 `^(local user|本地用户|guest|访客)$`。
- **更优替代方案**：将 Starter Prompts 抽为域配置数组（支持插件注册），问候语提取到 `lib/user-display-name.ts`。

#### 8. `apps/web/src/components/agent-workspace/AgentFitAnalyticsHeader.tsx`
- **行数**：317 行
- **职责**：`AgentWorkspace` 右栏顶部展示岗位契合度环形仪表盘（带缓动计数动画）、已核实/待核验/缺口比例条、重跑分析/应用提案按钮及提案状态筛选 Tab。
- **使用状态**：`ACTIVE`（由 `AgentWorkspace.tsx:3012` 渲染）。
- **目录重构规划**：迁至 `apps/web/src/domains/career/advisor/JobFitAnalyticsHeader.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 高频 `setState` 动画与空跳】L5-41**：`useAnimatedCounter` 在每次 `stats.score` 变化时以 60fps 连续 `setCurrent` 驱动整棵 `AgentFitAnalyticsHeader`（含作为 `children` 传入的整个 `AgentProposalListSection` 提案列表！）每帧重渲染 ~25 次！即使 `target === lastFrameValue.current`（如初始 0->0），仍启动 420ms 空跑 `requestAnimationFrame` 循环（L20-37）。
  2. **【P3 缺少 `role="tablist"` 与 `aria-pressed`】L282-310**：4 个提案筛选按钮缺少 `aria-pressed={active}` 或 `role="tab"` 语义，屏幕阅读器无法感知当前筛选态。
- **更优替代方案**：将环形进度与数字封装为独立子组件 `<FitScoreRing score={stats.score} />`，防止动画重渲染穿透到 `children` 提案列表；在 `start === target` 时直接短路跳过 rAF。

#### 9. `apps/web/src/components/agent-workspace/AgentJdDetailsView.tsx`
- **行数**：278 行
- **职责**：`AgentWorkspace` 左侧“岗位画像”页签内容，展示技术栈命中芯片、岗位核心职责与任职资格列表，并关联提案证据标签。
- **使用状态**：`ACTIVE`（由 `AgentWorkspace.tsx:2404` 渲染）。
- **目录重构规划**：迁至 `apps/web/src/domains/career/advisor/JobDetailsView.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 技术栈子串误命中】L97-100**：`candidateSkills.some((s) => s.includes(tech.toLowerCase()) || tech.toLowerCase().includes(s))` 双向裸子串匹配，导致简历含 `"C"`、`"R"`、`"Go"` 等短技能名时会错误命中 `"React"`、`"MongoDB"`、`"Docker"`、`"Google Cloud"`，虚高命中率。
  2. **【P1 资格与提案匹配错误】L217**：`proposals.find((p) => item.includes(p.jdItem.slice(0, 15)) || p.jdItem.includes(item.slice(0, 15)))` 在 `p.jdItem` 为空字符串或前缀均为常见模板词时产生大量假阳性错配，且在 `.map()` 内 O(N×M) 扫描。
  3. **【P3 英文模式漏翻译】L57**：`{displayQualifications.length + displayResponsibilities.length} 项要求` 未经 `t(...)` 国际化。
- **更优替代方案**：技能匹配改用标准化词边界/同义词表（`@better-me/core`）；提案关联改用结构化 `requirementId` 索引而非前 15 字子串猜测。

#### 10. `apps/web/src/components/agent-workspace/AgentProposalListSection.tsx`
- **行数**：526 行
- **职责**：`AgentWorkspace` 右栏提案审阅列表，提供缺口折叠汇总、逐条采纳/微调/忽略、原文对比 Diff 展开，以及前端事实保真守卫（新增数字拦截与勾选确认）。
- **使用状态**：`ACTIVE`（由 `AgentWorkspace.tsx:3034` 渲染；1 个测试文件引用）。
- **目录重构规划**：迁至 `apps/web/src/domains/career/advisor/ProposalReviewList.tsx`，将单条卡片拆出为 `memo(ProposalReviewCard)`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 渲染期重复计算无缓存】L169-193**：每条提案在列表每次渲染（含编辑单条 `editedText` 的每次击键）都会同步调用 `checkRewriteFactPreservation` 正则扫描及 `getClaimText` 遍历，且未按卡片 `memo` 隔离。
  2. **【P2 局部核验态跨岗位残留】L71**：`verifiedNovelIds` 为组件内部 state，切换岗位或重新分析后若提案 ID 复用或反复切岗，状态字典只增不减且未与持久化 `decisions` 同步（刷新页面后已勾选的核验态丢失，若用户想再改决策需重勾）。
  3. **【P3 无障碍与语义缺失】L116-130**：缺口汇总折叠按钮缺少 `aria-expanded={showGapsSummary}`。
- **更优替代方案**：拆出 `memo(ProposalCard)` 并对 `checkRewriteFactPreservation` 结果做 `useMemo`；将 `verifiedNovelIds` 与 `matchKey` 关联重置或并入 `ProposalDecision` 数据结构。

#### 11. `apps/web/src/components/agent-workspace/AgentReplyActionsCard.tsx`
- **行数**：608 行
- **职责**：渲染助手回复附带的 7 类结构化交互卡片：`clarification_bundle`、`company_card`、`resume_proposal`、`interview_defense`、`badge_3d`（vork Metal 3D 徽章）、`strategy_briefing`、`resume_refactor_plan`、`next_steps`。
- **使用状态**：`ACTIVE`（被 `AgentWorkspace.tsx:307` 与 `AgentCompanion.tsx:1438` 共用，同时 `TranslateFn` 类型被 8 个文件导入）。
- **巨石文件拆分方案（>=600 行，当前 608 行 -> 目标单文件 <=150 行）**：
  1. `os/chat-engine/ActionCardRegistry.tsx`（通用卡片分发器 + 内置通用卡片 `ClarificationBundleCard`、`NextStepsCard`、`MediaArtifactCard`）
  2. `domains/career/cards/ResumeProposalActionCard.tsx`（L135-290）
  3. `domains/career/cards/CompanyAndDefenseCards.tsx`（L95-132, L293-328）
  4. `domains/career/cards/StrategyAndRefactorCards.tsx`（L418-560）
  5. `domains/vork/VorkBadge3DActionCard.tsx`（L331-415，将 macOS Metal 专属 3D 徽章卡片与通用对话解耦）
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 跨消息 `copiedId` 碰撞 & `AgentWorkspace` 反馈死锁】L316, L323, L400, L407, L471, L480**：未使用 `msgId` 构造唯一复制键（写成 `card-${aIdx}` / `badge-${aIdx}` / `briefing-md-${aIdx}`），在 `AgentCompanion` 中跨消息误点亮，在 `AgentWorkspace.tsx:312` 中因与 `msg.id` 不匹配导致复制反馈**永远不生效**。
  2. **【P2 领域卡片硬耦合且无插件扩展点】L72-605**：把求职卡片、3D 光追徽章卡片和通用澄清卡全部硬编码在单个 `actions.map` 中；第三方或新域（如编程/科研 Agent）无法注册自定义 Action Card。
  3. **【P2 `badge_3d` 中文硬编码且依赖特定渲染器】L343, L363**：`⚡️ vork Metal 物理光追` 与 `OpenPBR 物理着色 · Metal 硬件加速` 未国际化，且下载文件名（L384）未清洗非法路径字符（对比 `StrategyBriefingCanvas.tsx:135` 做了正则清洗）。
  4. **【P3 `rel="noreferrer"` 缺少 `noopener`】L121**：建议统一为 `rel="noopener noreferrer"`。
- **更优替代方案**：改用 `Record<ActionCardType, ActionCardRenderer>` 注册表模式；所有 `copiedId` 统一带 `${msgId}:` 前缀。

#### 12. `apps/web/src/components/agent-workspace/AgentWorkflowStepper.tsx`
- **行数**：162 行
- **职责**：在 `AgentCompanion` 顶部展示 4 阶段“证据驱动简历重构进度轨”（初诊定调 -> 证据核查 -> 双语成稿 -> 预检与口径），支持折叠与点击跳转。
- **使用状态**：`ACTIVE`（由 `AgentCompanion.tsx:1345` 渲染）。
- **目录重构规划**：迁至 `apps/web/src/domains/career/companion/ResumeWorkflowStepper.tsx`；将其样式从 `proactive-intake.css` 拆分出独立 CSS。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 隐式 CSS 副作用依赖】L1-5**：未导入自身样式文件，完全依赖同级 `ProactiveImportIntakeCard.tsx:25` 顺带导入的 `proactive-intake.css`（L316-506）！一旦 `ProactiveImportIntakeCard` 被懒加载或按需渲染，`AgentWorkflowStepper` 样式会彻底崩坏。
  2. **【P2 激活阶段计算跳步 Bug】L37-43**：当 `hasIntake === true`、`pendingFactAudits === 0` 且 `intakeSubmitted === false` 时，`activeStage` 直接跳过第 1 阶段 `"intake"` 变成 `"refactor"`，导致尚未提交初诊约束的用户看到第 1 步未完成但第 3 步被高亮为当前步骤。
  3. **【P3 领域绑定不可复用】L53-101**：4 阶段步骤全部写死为简历双语重构流程，不支持通用 Agent 任务流（如 Plan -> Execute -> Verify）。
- **更优替代方案**：独立引入自身 CSS；修正 `activeStage` 为 `!intakeSubmitted ? (hasIntake && pendingFactAudits > 0 ? "audit" : "intake") : ...`；抽象通用 `<WorkflowStepper stages={...} />`。

#### 13. `apps/web/src/components/agent-workspace/ClarificationBundleCard.tsx`
- **行数**：344 行
- **职责**：通用结构化多题澄清卡（支持单选、多选、跳过、自由补充输入、进度条与提交为下一轮用户消息）。这是 Batch 1 中**最接近开源通用 Agent OS 原语**的优质组件。
- **使用状态**：`ACTIVE`（被 `AgentReplyActionsCard.tsx:74` 与 `ProactiveImportIntakeCard.tsx:345` 共用）。
- **目录重构规划**：升级沉淀至 `apps/web/src/os/chat-engine/ClarificationBundleCard.tsx`（完全领域无关）。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 React Pure Updater 违规副作用】L120-127**：在 `setSkipped((prev) => { ... if (nextSkipped) { setSelectedIds(...); setFreeTexts(...); } return ...; })` 的状态更新函数内部调用另外两个 `setState`，违反 React 纯函数 updater 约束，在 React StrictMode 下会重复触发嵌套状态调度并造成并发渲染隐患。
  2. **【P2 组件未在 `cardKey` 变化时重置局部状态】L77-81**：若父组件用下标 `key={aIdx}`（见 `AgentReplyActionsCard.tsx:75`）且消息列表变化导致复用实例，旧题目的 `selectedIds`/`freeTexts`/`skipped` 会串到新卡片中。
  3. **【P3 纯英文选项拆分失效】L51**：`renderOptionLabel` 仅查找中文全角冒号 `"："`，英文选项使用半角 `": "` 时无法获得加粗引导头样式。
- **更优替代方案**：在 `toggleSkip` 中基于当前 `skipped[questionId]` 计算 `nextSkipped`，同级并列调用 `setSkipped`/`setSelectedIds`/`setFreeTexts`；父级 `key` 改用 `cardKey`；支持 `/: |：/` 双语分隔符。

#### 14. `apps/web/src/components/agent-workspace/ProactiveImportIntakeCard.tsx`
- **行数**：372 行
- **职责**：简历导入后的本机零额度离线初诊卡片，包含优势/风险展示、逐句事实与归属核查单、本机代码目录只读扫描挂载（`scanLocalProjectDirectory`）、脱敏授权开关与 4 题澄清卡嵌入。
- **使用状态**：`ACTIVE`（由 `AgentCompanion.tsx:1360` 渲染）。
- **目录重构规划**：迁至 `apps/web/src/domains/career/companion/ProactiveResumeIntakeCard.tsx`；拆出通用 `os/evidence/LocalDirectoryEvidenceHarvester.tsx`（可被任意域复用于本地项目证据扫描）。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 扫描覆盖已挂载项目且缺少取消/卸载保护】L86-103**：`handleScanLocalDir` 没有 `AbortController` 与组件卸载守卫；且 L94 `setProjects(res.projects)` 直接整表覆盖 `mountedProjects`，若用户扫描目录 A 勾选了项目后再扫目录 B，目录 A 的已挂载证据会被静默清空。
  2. **【P2 跨平台硬编码 macOS 默认路径】L65**：`useState("~/Documents/Code")` 硬编码类 Unix 路径，Windows 桌面端用户无法直接扫描。
  3. **【P2 默认预勾选共享简历开关与上下文隐私声明张力】L63, L74**：`includeResumeOnSubmit` 默认 `true`，即使用户在顶栏显式关闭了 `shareResumeContext`，卡片内仍默认预勾选并在提交时于 L359-361 自动翻开父级 `shareResumeContext(true)`，容易超出“默认私有、显式授权”的心理预期。
- **更优替代方案**：目录扫描改用增量合并（按 `proj.id` 去重保留已勾选项目）+ 桌面端原生目录选择器（Electron `dialog.showOpenDialog`）替代手填路径；支持 `AbortController` 取消。

#### 15. `apps/web/src/components/agent-workspace/StrategyBriefingCanvas.tsx`
- **行数**：506 行
- **职责**：双栏结构化策略简报画布，支持渲染 KPI 锚点、风控清单、中英双语话术、目标路径分层矩阵、简历重构对照表、日历阶段节奏及导出 `.md`。
- **使用状态**：`ACTIVE`（被 `AgentWorkspace.tsx:2879`、`AgentCompanion.tsx:1935`、`AgentReplyActionsCard.tsx:22` 引用）。
- **目录重构规划**：拆分为通用 `os/canvas/StructuredBriefingCanvas.tsx`（只消费数据驱动的 section blocks 与泛型 `actions`）与求职域适配器 `domains/career/advisor/CareerStrategyCanvasAdapter.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P0 严重硬编码个人求职画像（反开源/反多租户）】L266, L274, L288, L298, L406, L440, L82**：
     - L266 写死 `onClick={() => onOpenJobSearch("上海 外企 不出差 全栈 .NET React Vue")}`——无论任何用户、任何行业/城市/技术栈，点击按钮都会去搜索创始人本人的上海 .NET/React/Vue 外企岗！
     - L274（“去求职地图筛上海外企岗”）、L288（“打开简历工坊改 2 页英文版”）、L298（“我的 4 段外企面试必背英文逐字稿”）、L406（“目标外企分层与破局打法”）、L440 & L82（“去现场化重构对照表”）全部为单一用户定制文案。
  2. **【P2 Markdown 导出硬编码中文标题】L44, L52, L60, L71, L82, L93**：`formatStrategyBriefingMarkdown` 未接收 `t` 参数，英文界面下复制/导出的 `.md` 章节标题和表头全部输出硬编码中文。
  3. **【P3 未对 `formatStrategyBriefingMarkdown` 做 `useMemo`】L128**：每次父级 `copiedId` 或 `chatBusy` 变化都重新拼接整份 Markdown。
- **更优替代方案**：立即移除 L266 硬编码查询字符串，改为由 `briefing.suggestedSearchQuery` / `briefing.handoffActions`（模型或业务策略层生成）数据驱动；所有标题与表头通过 schema 驱动或 `t()` 国际化。

#### 16. `apps/web/src/components/agent-workspace/clarification-bundle.css`
- **行数**：703 行
- **职责**：`ClarificationBundleCard` 独立样式表（含浅色/深色双选择器、选项单多选指示器、进度条、`prefers-reduced-motion` 支持）。
- **使用状态**：`ACTIVE`（由 `ClarificationBundleCard.tsx:5` 导入）。
- **巨石/大文件拆分与重构方案（>=600 行，当前 703 行 -> 目标 <=350 行）**：
  1. 移除冗余双主题覆盖：全文件重复写 `.clarify-card.is-dark ... , html[data-theme="dark"] ...`（如 L14-19, L36-43, L72-77, L125-132, L360-383, L648-654），改用 CSS 语义 token 变量（`--clarify-*` 仅在 `:root` 和 `html[data-theme="dark"]` 声明一次，可削减 ~45% 体积）。
  2. 消除对抗侧边栏全局重置的特异性 hack（`.agent-sidebar .clarify-option` 等 L276, L327, L348, L353, L362, L369, L570），根治 `agent-sidebar.css` 中过宽的元素选择器 `button` 污染。
- **发现的逻辑 / 样式 / 性能缺陷（精确 1-based 行号）**：
  1. **【P2 特异性补丁与 CSS 泄漏】L1, L276, L327, L570, L643-672**：注释 L1 自认 `immune to sidebar button resets`，被迫为每个按钮重复加 `.agent-sidebar` 前缀提高权重，维护成本翻倍；深色模式在 `.clarify-card.is-dark` 与 `html[data-theme="dark"]` 下双重定义易漂移。
  2. **【P3 硬编码降级色值】L120, L236, L379, L527**：大量内联十六进制色值与设计系统 token 混用。
- **更优替代方案**：配合 CSS `@layer` / CSS Modules 或统一 token 变量迁入 `os/chat-engine/clarification-bundle.css`。

#### 17. `apps/web/src/components/agent-workspace/proactive-intake.css`
- **行数**：818 行
- **职责**：混合存放 3 个不同组件的样式：`ProactiveImportIntakeCard`（L1-315, L508-719）、`AgentWorkflowStepper`（L316-507）以及 `AgentCompanion` 的模态画布遮罩 `.companion-canvas-backdrop` / `.companion-canvas-sheet`（L720-760）。
- **使用状态**：`ACTIVE`（仅由 `ProactiveImportIntakeCard.tsx:25` 导入）。
- **巨石/大文件拆分方案（>=600 行，当前 818 行 -> 拆分为 3 个独立文件）**：
  1. `domains/career/companion/proactive-intake.css`（~320 行，仅保留初诊与代码扫描卡片样式）
  2. `domains/career/companion/workflow-stepper.css`（~160 行，由 `AgentWorkflowStepper.tsx` 显式导入）
  3. `os/canvas/canvas-modal.css`（~50 行，由 `AgentCompanion.tsx` 或通用模态组件显式导入）
- **发现的逻辑 / 样式 / 性能缺陷（精确 1-based 行号）**：
  1. **【P1 跨组件隐式 CSS 挂载耦合】L317-506, L721-759**：`AgentWorkflowStepper` 和 `AgentCompanion` 的模态框样式寄宿在本文件中，却只靠 `ProactiveImportIntakeCard.tsx:25` 静态导入生效，破坏组件边界与代码分割（Code Splitting）安全性。
  2. **【P2 重复 hover 规则冲突】L429-433 vs L770-773**：`.agent-workflow-step-btn:hover` 在 L429 和 L770 定义了两套不同背景色（`var(--ui-surface)` vs `var(--ui-hover)`）且选择器特异性不同（`.agent-workflow-stepper .agent-workflow-step-btn` 高于 `.agent-workflow-step-btn`），导致 L770-773 成为**死 CSS 规则**。
  3. **【P3 主题变量定义重复】L19-28, L110-114, L138-143 等**：同样存在 `.is-dark` 与 `html[data-theme="dark"]` 双轨声明冗余。
- **更优替代方案**：按组件一对一拆分样式文件，删除 L770-773 死规则，使用 CSS 变量收敛深浅主题。

---

## Batch 2 阶段总结：Execution Visualizer、多账号模型调度器、桌面萌宠与通用 Agent 基础设施（30 文件，11,378 行）

### 1. 核心架构与演进冗余洞察
1. **最接近开源通用 Agent OS 标准的资产群**：
   - `agent-visualizer/*`（6 文件）与 `AgentPlannerWorkspace.tsx`（872 行，双层规划引擎）整体高度领域无关，具备事件归约（`applyExecutionEvent`）、可折叠推理链、工具时间线、上下文水位告警与跨领域目标/Sprint 规划能力，可直接沉淀为 OS 核心子系统。
2. **多账号/模型控制面严重分裂成 4 套重叠 UI**：
   - `ChatGptComposerMenu.tsx`（1,990 行）与 `ChatGptAgentControls.tsx`（781 行）各自完整复制了 ChatGPT PKCE 授权、弹窗管理、1.5s 轮询、模型目录拉取、限额恢复弹窗；同时 `AgentBaseControls.tsx`（统一路由策略）、`AgentReaderTools.tsx`（旧项目阅读工具）、`AgentTopBarStatus.tsx`（顶部连通性探测）并存，导致多账号状态同步靠 3 个全局自定义事件总线胶水维系。
3. **关键 P0/P1 竞态与性能炸弹**：
   - `ChatGptComposerMenu.tsx:677-712` 的原生 CLI 登录轮询 `useEffect` 把 `nativeLoginByProvider` 放进依赖数组，导致每次 1.2s 轮询成功回写 `state: "complete"` 时立刻触发 `cleanup -> controller.abort()`，**把同一帧刚发出的 `refreshNativeProviders(controller.signal)` 直接掐断**！且 `ChatGptComposerMenu.tsx:328` 注释泄漏创始人真实个人邮箱（PII）。
   - `AgentSpeechControl.tsx:36-40` 每次渲染返回全新对象字面量（含未 memo 化的内联 `readText`），传给 `AgentWorkspace.tsx:2539` 的 `memo(AdvisorChatMessageRow)` 后**使全聊天列表的 `React.memo` 彻底失效**，每次打字重渲全部 24 条 Markdown 消息。
   - `AgentExecutionVisualizer.tsx:148-156` 在实时态以 10Hz（100ms）`setInterval` 全量重渲 SVG + 推理面板 + 工具链；`execution-state.ts:248-271` 每来一个 `thought_delta` 对全文重跑正则拆分（O(N²)），且 L678 存在 `1m 60s` 进位 Bug。
   - `AgentMarkdownRenderer.tsx:301-304` 在全局共享 Markdown 渲染器的每一个 `blockquote` 强行注入中文职业标签 `核心防守准则 / 顾问指导建议`，严重破坏通用 OS 渲染语义。
   - `BetterMeAgentCenter.tsx:68` 面板打开时无条件每秒 `setTick(Date.now())` 重渲整个中心（含全量历史过滤与子面板），即便没有任何运行中任务。

### 2. Batch 2 目标目录重构规划
- `apps/web/src/os/execution-visualizer/`：收编 `agent-visualizer/*` 全部 6 文件 + `AgentReplyMeta.tsx` + `AgentExecutionLog.tsx`
- `apps/web/src/os/model-hub/`：合并 `ChatGptComposerMenu.tsx` + `ChatGptAgentControls.tsx` + `AgentBaseControls.tsx` + `AgentReaderTools.tsx` + `AgentTopBarStatus.tsx` 底层共享 hooks（`useChatGptAccounts`、`useNativeCliAccounts`、`useAntigravityAcp`），统一单源多账号 Store
- `apps/web/src/os/planner/`：沉淀 `AgentPlannerWorkspace.tsx`（拆分出表单、Sprint、Roadmap 三子视图）
- `apps/web/src/os/agent-center/`：`BetterMeAgentCenter.tsx`、`AgentTaskLedger.tsx`、`AgentBackupControls.tsx`、`OneOffAgentTask.tsx`（移除对 `CareerCapabilityTask` 的硬依赖，改由域插件注册）
- `apps/web/src/os/companion-pet/`：将 `AgentPetLauncher.tsx` 拆为状态机 + 媒体舞台 + 矢量 SVG 库 + 工坊弹窗
- `apps/web/src/os/media/`：`AgentMarkdownRenderer.tsx`（去职业硬编码）、`AgentSpeechControl.tsx`、`AgentVoiceInput.tsx`、`AgentBrandIcon.tsx`、`agent-icon-manifest.ts`
- `apps/web/src/extensions/vork-studio/`：将 macOS Metal 专属的 `desktop/VorkStudioCard.tsx` 独立为可选扩展包

---

### Batch 2 逐文件审计台账（File-by-File Ledger）

#### 18. `apps/web/src/components/AgentBackupControls.tsx`
- **行数**：50 行
- **职责**：在 `BetterMeAgentCenter` 中提供浏览器持久化存储检查/申请（`navigator.storage.persisted/persist`）、JSON 备份导出与 <=8MB 只读档案追加恢复。
- **使用状态**：`ACTIVE`（由 `BetterMeAgentCenter.tsx:89` 渲染）。
- **目录重构规划**：迁至 `apps/web/src/os/agent-center/AgentBackupControls.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 异步卸载后 setState 与文件读取无并发锁】L37, L40-46**：`navigator.storage.persist()`、`file.text()` 与 `agent.importBackup()` 缺少 `mountedRef` 保护；L41 `await file.text()` 未检查或加锁 `busy`，连续选择两个大备份文件可能产生乱序 `setCandidate`。
  2. **【P3 领域措辞耦合】L33-35, L44**：提示文案硬编码“简历”“岗位”，开源 OS 下应抽象为“工作区业务资产”。
- **更优替代方案**：加入 `mountedRef` + 请求代次计数器（`seqRef`）保护异步导入与持久化申请。

#### 19. `apps/web/src/components/AgentBaseControls.tsx`
- **行数**：82 行
- **职责**：旧版/设置页统一 Agent 底座路由策略编辑器（手动/自动备援链/传统 API 与 ChatGPT 模式切换 + 尝试轨迹查看）。
- **使用状态**：`ACTIVE`（由 `BetterMeAgentCenter.tsx:45` 渲染；2 个测试文件引用），与 `ChatGptComposerMenu.tsx` 存在**控制面重叠（`LEGACY_DUPLICATE` 候选）**。
- **目录重构规划**：迁入 `apps/web/src/os/model-hub/AgentRoutingPolicyEditor.tsx`，仅保留策略编排能力并对接统一账号 Store。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 下拉框缺少未知首选回退项导致视图与状态脱节】L70 vs L49**：顶部下拉框 L49 为不在 `items` 列表中的 `policy.preferred` 补充了 `<option value={policy.preferred}>`，但表单内“首选底座”下拉框 L70 未补该回退项；当能力探测失败或工具已卸载时，UI 显示第一个工具而实际 `draft.preferred` 仍指向旧值。
  2. **【P2 监听事件后未中止前一次请求】L21-24**：`window.addEventListener("betterme:native-tools-changed", refresh)` 共用外层单个 `controller`，多次触发 `refresh` 并发请求无序覆盖 `setItems`。
- **更优替代方案**：每次 `refresh` 维护独立的 `AbortController`；L70 同步补齐未知 `draft.preferred` 选项。

#### 20. `apps/web/src/components/AgentBrandIcon.tsx`
- **行数**：33 行
- **职责**：按运行时/供应商 ID 渲染品牌 SVG/WebP 图标，并带 `onError` 回退至 `simple-icons` 或 `lucide-react`。
- **使用状态**：`ACTIVE`（被 `AgentCompanion`、`AgentTopBarStatus`、`NativeToolConnections`、`StudioRuntimeIcon`、`DynamicIsland` 5 处引用；2 个测试引用）。
- **目录重构规划**：迁至 `apps/web/src/os/media/AgentBrandIcon.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 静态配置被硬编码分支架空】L13-21 vs `agent-icon-manifest.ts:26-32`**：L13 硬编码 `officialAssets` 拦截了 `claude-code`、`codex`、`antigravity`，导致 `agent-icon-manifest.ts` 中配置的 `claude-code-3d-v1.webp` 和 `codex-3d-v1.webp` 永远不可达；且一旦 `officialAssets` 加载失败（`failed = true`），L22 的 `!failed` 也一起跳过，直接掉回单色 SVG。
- **更优替代方案**：统一由 `agent-icon-manifest.ts` 声明有序 fallback 链 `[officialSvg, generatedWebp, simpleIcon, lucideIcon]`，消除两处重复真相源。

#### 21. `apps/web/src/components/AgentExecutionLog.tsx`
- **行数**：110 行
- **职责**：传统受控任务（`OneOffAgentTask`、`ProjectUnderstandingPanel`、`ResumeWritingCopilot`）的实时动态与可折叠分组回执日志。
- **使用状态**：`ACTIVE`（3 处源码引用；1 个测试引用），与新一代 `AgentExecutionVisualizer.tsx` 属于**双轨并存（`LEGACY_DUPLICATE` 特征）**。
- **目录重构规划**：迁至 `apps/web/src/os/execution-visualizer/AgentAuditReceiptLog.tsx`，收敛为 `AgentExecutionVisualizer` 下的原始审计回执抽屉。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 实时流每帧 O(N) 递归重算分组】L92, L96**：当 `live && entries.length > 3` 时递归渲染 `<AgentExecutionLog entries={entries} />`，每次新事件到达无 `useMemo` 直接重跑全量 `groupExecutionEntries(entries)`。
  2. **【P2 脆弱的后端英文原文硬匹配】L35-47**：通过写死整句英文字符串 `detail === "Conversation and exact context granted; ..."` 和正则 `/^free_chat send (\d+\/\d+);/` 做本地化，后端日志稍改一词即失效，且 L36/L42 夹带“简历/岗位”领域词。
- **更优替代方案**：后端事件改发结构化 `eventCode + params`；前端以 `useMemo` 缓存分组计算。

#### 22. `apps/web/src/components/AgentExternalHandoff.tsx`
- **行数**：37 行
- **职责**：当用户希望把任务手动带到外部网页模型（ChatGPT/Claude/Gemini/DeepSeek）时，组装带安全边界提示的任务包并复制，以及粘贴回填与人工复核勾选。
- **使用状态**：`ACTIVE`（由 `AgentWorkspace.tsx:1738` 渲染；1 个测试引用）。
- **目录重构规划**：抽离通用 `apps/web/src/os/chat-engine/ExternalModelHandoff.tsx`（支持外部注入上下文附件，不绑定 `DrawerJobContext`）。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 每帧序列化大对象】L17, L24**：在组件顶层每次渲染（含 30k 字符 textarea 每次击键）都执行 `JSON.stringify(job)` 和全量 `payload` 字符串拼接，未使用 `useMemo`。
  2. **【P3 领域文案写死】L15, L32-33**：默认任务目标、复选框及提示语绑定“岗位/面试/简历”。
- **更优替代方案**：用 `useMemo` 缓存 `jobFingerprint` 与 `payload`；将 `job` 泛化为 `attachments: ExternalContextAttachment[]`。

#### 23. `apps/web/src/components/AgentGuideCoach.tsx`
- **行数**：56 行
- **职责**：侧边栏教程点击“去实操”后的非模态高亮定位教练条，使用 `MutationObserver` + `ResizeObserver` + `createPortal` 实时追踪目标元素并裁剪到滚动容器可视区。
- **使用状态**：`ACTIVE`（由 `AgentSidebar.tsx:491` 渲染；1 个测试引用）。
- **目录重构规划**：迁至 `apps/web/src/os/onboarding/SpotlightCoachBar.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 非空断言崩溃风险】L11**：`AGENT_LESSONS.find(item => item.id === lessonId)!` 未做空值兜底。
  2. **【P2 全中文硬编码 + 高频 JSON 序列化比较】L39, L50-53**：完全未使用 `useUiPreferences()` 的 `t()` 国际化；L39 在每次滚动/resize 的 rAF 回调里用 `JSON.stringify(previous) === JSON.stringify(next)` 比较 4 个数字字段。
- **更优替代方案**：改为 4 字段数值相等比较；接入 `t()` 与安全 `if (!lesson) return null;`。

#### 24. `apps/web/src/components/AgentHelpHome.tsx`
- **行数**：55 行
- **职责**：侧边栏顶栏问号按钮打开的使用指南目录 `<dialog>`，按当前 Tab 置顶推荐 3 个常见问题。
- **使用状态**：`ACTIVE`（由 `AgentSidebar.tsx:488` 渲染；1 个测试引用）。
- **目录重构规划**：迁至 `apps/web/src/os/onboarding/AgentHelpDirectory.tsx`，主题列表改为由注册的域插件贡献。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 领域主题硬编码】L9-18, L53**：目录固定写死“完善一条简历经历”“不会修改简历”，在通用桌面 OS 其他应用域下语义错位。
  2. **【P3 原生 `showModal()` 兼容性无保护】L38**：在部分测试/旧嵌入式环境中 `dialog.showModal` 若抛 `InvalidStateError` 未加 `try/catch`。
- **更优替代方案**：支持通过 Registry 注册领域帮助主题，保留通用 OS 主题（工具、恢复、备份、记忆）。

#### 25. `apps/web/src/components/AgentMarkdownRenderer.tsx`
- **行数**：578 行
- **职责**：手写块级 + 行内 Markdown 解析与渲染器（标题、代码块+复制、表格、引用、有序/无序列表、粗体、行内代码、链接与 `【标签】`）。
- **使用状态**：`ACTIVE`（被 `AgentCompanion`、`AgentWorkspace`、`JdMatchDrawer`、`MockInterviewPanel`、`OneOffAgentTask` 5 处共用；2 个测试引用）。
- **目录重构规划**：迁至 `apps/web/src/os/media/AgentMarkdownRenderer.tsx`，并考虑拆出 `markdown-parser.ts`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P0/P1 通用 Markdown 引用块被硬编码污染为职业防守文案】L301-304**：每一处 `> 引用` 都会被强行加上 `<Shield />` 与硬编码中文 `"核心防守准则 / 顾问指导建议"`！在英文界面、代码分析或普通问答场景下严重误导且破坏内容语义。
  2. **【P1 缺失标准 Markdown 语法与解析缺陷】L151, L186, L474-476**：
     - L151 仅匹配 `#{1,4}`，忽略 `#####` (H5) 与 `######` (H6)；
     - L186 `cur.replace(/^>\s?/, "")` 未先剥离缩进空格，但 L185 用 `cur.trim().startsWith(">")` 判定，导致带缩进引用残留 `>`；
     - L474-476 缺少斜体 `*text*`、删除线 `~~text~~`、嵌套列表支持，且硬编码识别中文职业关键词 `防守/话术/考点/STAR/润色`（L513-544）。
  3. **【P2 复制定时器泄漏与未国际化】L439, L459**：`CodeBlock` 的 `setTimeout(() => setCopied(false), 1800)` 无卸载清理；`"已复制"` / `"复制"` 未国际化。
- **更优替代方案**：使用成熟的 `react-markdown` + `remark-gfm`（或修复手写解析器并彻底移除 L301-304 和 L513-544 的求职硬编码，改为可选插件规则）。

#### 26. `apps/web/src/components/AgentPetLauncher.tsx`
- **行数**：1,450 行
- **职责**：右下角悬浮 3D 桌面萌宠 Agent 启动器，内置 7 种角色目录、8 状态动作机、自定义视频/WebP IndexedDB 媒体槽、提示词复制、440 行手绘矢量 3D SVG 兜底模型及鼠标追踪 3D 倾角。
- **使用状态**：`ACTIVE`（由 `AgentSidebar.tsx:533` 渲染，常量被 `DesktopSettings.tsx` 引用；1 个测试引用）。
- **巨石文件拆分方案（>=600 行，当前 1,450 行 -> 目标单文件 <=280 行）**：
  1. `os/companion-pet/pet-catalog.ts`（抽取 L36-122：角色与配饰配置，去求职硬编码）
  2. `os/companion-pet/PetMediaStage.tsx`（抽取 L123-212：双缓冲视频/WebP 交叉淡入舞台）
  3. `os/companion-pet/PetVector3DModel.tsx`（抽取 L214-651：438 行矢量 3D SVG 模型，按需懒加载）
  4. `os/companion-pet/PetStudioPopover.tsx`（抽取 L1141-1365：换宠工坊与素材上传弹窗，仅在 `wardrobeOpen` 时懒加载）
  5. `os/companion-pet/AgentPetLauncher.tsx`（仅保留状态机与启动按钮壳，<=240 行）。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 3D 倾角 CSS 变量每渲染周期被强制归零抖动】L939-942 vs L1084-1089, L1113**：`mousemove` rAF 直接用 `node.style.setProperty("--pet-rx", ...)` 写入 DOM 以避免重渲，但 JSX L1113 每次渲染都把字面量 `style={{ "--pet-rx": "0deg", ... }}` 重新交给 React，只要 `hovered`/`blinking`/`autoHeadTurn`/`playToken` 任一变化，React 就会把倾角瞬间重置为 `0deg` 造成视觉回弹抖动！
  2. **【P1 破坏自身预热缓存的 `?p=` 查询参数】L758 vs L899**：L758 预热原始 URL `builtInPack.states[state]`，但 L899 每次切换状态拼上 `?p=${playToken}` 强制绕过浏览器内存/HTTP 缓存，导致预热白费且反复重新请求/解码大体积 WebP 动图。
  3. **【P1 异步上传/重置缺少角色切换并发保护】L995-1046**：`await saveCustomPetMedia(...)` / `deleteCustomPetMedia(...)` 期间若用户切换了角色，回调仍会修改新角色的 `customMedia` 状态并错误 revoke 新角色的 `blob:` URL。
  4. **【P1 React Pure Updater 嵌套 `setState` 违规】L1377-1380**：在 `setWardrobeOpen((current) => { if (current) setStudioPreviewState(null); return !current; })` 中触发另一个 `setState`。
  5. **【P2 求职文案耦合进桌面 OS 宠台】L79, L88, L106**：台词写死“改简历”“冲刺心仪 Offer”“AI 职业搭档”。
- **更优替代方案**：移除 `style={styleVars}` 改在 CSS 设默认值；切宠时记录请求 `petId` 校验防串台；将 438 行矢量模型和工坊弹窗做 `React.lazy` 拆分以减轻首屏包体积。

#### 27. `apps/web/src/components/AgentPlannerWorkspace.tsx`
- **行数**：872 行
- **职责**：通用双层规划引擎工作台（长期里程碑/达标门禁 + 本周冲刺容量/今日聚焦 + 偏差检测与重排 + 客观实证记录），支持跨领域（`general / learning / project / fitness` 等）。
- **使用状态**：`ACTIVE`（由 `GrowthWorkspace.tsx` 挂载；1 个测试引用）。
- **巨石文件拆分方案（>=600 行，当前 872 行 -> 目标单文件 <=250 行）**：
  1. `os/planner/useAgentPlanner.ts`（抽取 L60-286：请求代次管理、`loadPlan`/`refreshAll`/`handleCreate`/`runCommand`）
  2. `os/planner/PlanCreatorForm.tsx`（抽取 L375-460：预设与目标创建表单）
  3. `os/planner/SprintHorizonView.tsx`（抽取 L462-762：偏差重排、容量条、今日聚焦与动作池）
  4. `os/planner/LongTermRoadmapView.tsx`（抽取 L764-869：长期里程碑与门禁证据记录）
  5. `os/planner/AgentPlannerWorkspace.tsx`（顶层壳，<=140 行）。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 空里程碑数组非空断言崩溃】L267-274**：`bundle.plan.milestones.find(...) ?? bundle.plan.milestones[0]!` 后直接读取 `activeMs.id`，当后端或自定义计划不含里程碑时直接抛出 `TypeError` 白屏。
  2. **【P2 命令提交无并发锁与无 AbortSignal】L200-262**：`handleCreate` 和 `runCommand` 未用 `ref` 锁防双击/连按 Enter，且 `client.command` / `client.list` 未透传 `AbortSignal`；每次命令后还固定多发一次 `client.list()`。
  3. **【P3 英文硬编码回退报错】L157**：`"Unable to reach plan service"` 未走 `t(...)`。
- **更优替代方案**：补充 `if (!activeMs)` 守卫；为命令加 `busyRef` 锁与 `AbortController`；后端 `command` 响应可顺带返回更新后的 summary 消除多余 `list()` 往返。

#### 28. `apps/web/src/components/AgentReaderTools.tsx`
- **行数**：113 行
- **职责**：在系统设置“模型与工具”中展示已安装的本机 CLI 能力、旧版项目阅读运行时选择器及 `NativeToolConnections` 授权详情。
- **使用状态**：`ACTIVE`（由 `AgentSidebar.tsx:101` 的 `AgentSettingsPanel` 渲染并挂载于 `DesktopSettings.tsx:614`）。
- **目录重构规划**：迁至 `apps/web/src/os/model-hub/LocalToolCapabilitiesSection.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 冗余全局事件自触发】L21-25, L104**：`refresh` 递增 `version` 并向 `window` 派发 `betterme:native-tools-changed`（通知 `AgentBaseControls`），而 `NativeToolConnections` 的 `onChange={refresh}` 又会触发一次能力重查，若两个组件同时处于设置页则重复触发双倍 `getCapabilities` IPC 请求。
  2. **【P3 条件返回前已建立依赖】L26-35**：设计较规范，但仍与 `AgentSidebar` 的 `readerRuntime` 旧状态强绑定（在 `routing.enabled` 时整个旧选择器 L68-86 变为历史遗留分支）。
- **更优替代方案**：使用统一的 `useNativeCapabilities()` 共享缓存 Hook，彻底消除组件间 `window.dispatchEvent` 与重复 RPC。

#### 29. `apps/web/src/components/AgentReplyMeta.tsx`
- **行数**：211 行
- **职责**：助手回复顶部的来源与状态元数据徽章栏（Provider、Model、Thinking Effort、耗时、执行源、完成/截断/失败状态与告警）。
- **使用状态**：`ACTIVE`（被 `AgentCompanion`、`AgentWorkspace`、`JdMatchDrawer` 共用；2 个测试引用）。
- **目录重构规划**：迁至 `apps/web/src/os/execution-visualizer/AgentReplyMeta.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P3 硬编码中文 Endpoint 品牌名】L44**：`[/^(?:localhost|127\.0\.0\.1|\[::1\])$/i, "Ollama · 本地"]` 在英文界面下也显示中文 `"本地"`。
  2. **【P3 重复函数定义】L28-35**：`formatEffortBadge` 与 `AgentExecutionVisualizer.tsx:49-56` 的 `formatEffortDisplay` 及 `ThinkingDepthSlider` 的 `effortDisplayLabel` 三处重复实现。
- **更优替代方案**：收敛 `formatEffortLabel` 到共享 `@better-me/agent-contracts` 或 `lib/agent-task-runtime.ts`；将 L44 本地化。

#### 30. `apps/web/src/components/AgentSpeechControl.tsx`
- **行数**：196 行
- **职责**：提供 `useAgentSpeech`、`useSessionAutoSpeech`、`AgentAutoSpeechToggle` 与 `AgentSpeechControl`，封装纯本机 Web Speech API 朗读（绝不回退云端 TTS）。
- **使用状态**：`ACTIVE`（被 `AgentCompanion`、`AgentWorkspace`、`LearningPathWorkspace` 共用；1 个测试引用）。
- **目录重构规划**：迁至 `apps/web/src/os/media/AgentSpeechControl.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 破坏下游 `React.memo` 的不稳定返回值】L36-40**：`useAgentSpeech` 每次调用都返回全新的对象字面量，且 `readText` 是每次重建的匿名函数；传给 `AgentWorkspace.tsx:2539` 的 `memo(AdvisorChatMessageRow)` 后导致 **24 条对话消息在用户输入每个字符时全部失效重渲**！
  2. **【P2 切换消息朗读触发全列表重渲】L21**：`useSyncExternalStore` 在顶层组件订阅了全局 `speech.state`，任何朗读相位变更（`starting -> speaking -> idle`）都会重渲整个工作台而不是仅重渲单个朗读按钮。
- **更优替代方案**：用 `useMemo` + `useCallback` 稳定返回对象；或将 `useSyncExternalStore` 下沉到 `AgentSpeechControl` 内部（仅当 `key === myKey` 变化时触发单条消息按钮重渲）。

#### 31. `apps/web/src/components/AgentTaskLedger.tsx`
- **行数**：48 行
- **职责**：展示并调整工作区共享根账（累计模型调用、工具读取、主动运行时长上限、收尾预留、原始输出产物与旧任务认领）。
- **使用状态**：`ACTIVE`（由 `BetterMeAgentCenter.tsx:90` 渲染；4 个测试引用）。
- **目录重构规划**：迁至 `apps/web/src/os/agent-center/WorkspaceBudgetLedger.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 账号切换后组件永久锁死 `invalid`】L15, L18-20**：`const [lease] = useState(captureIdentityLease)` 仅在挂载时抓取一次身份租约，租约失效后 `setInvalid(true)` 永远不会重置，除非外层销毁并重挂组件。
  2. **【P2 数字输入清空产生非法 `0`/`NaN`】L38**：`Number(event.target.value) * scale` 在用户退格清空输入框时立即把 `budget[key]` 写为 `0`，造成受控输入跳回 `0` 无法顺畅输入新数字。
  3. **【P2 领域命名残留】L2**：通用工作区预算账本依赖命名为 `CareerTaskBudgetSchema` 的契约。
- **更优替代方案**：使用字符串草稿态编辑数字输入框；在 `identity` 变更时重新签发租约或用 `ownerId` 作为组件 `key`；契约重命名为 `WorkspaceTaskBudgetSchema`。

#### 32. `apps/web/src/components/AgentTaskNavigation.tsx`
- **行数**：46 行
- **职责**：`AgentWorkspace` / `CareerStudioWorkspace` / `Growth` 之间切换的顶部子任务导航条。
- **使用状态**：`ACTIVE`（由 `AgentWorkspace.tsx:1713` 与 `App.tsx:1739`（经 `workspace-preload.ts`）双处挂载；2 个测试引用）。
- **目录重构规划**：迁至 `apps/web/src/domains/career/advisor/CareerAdvisorSubnav.tsx`（属于纯职业域二级导航，不应放在 OS 顶层 `Agent*` 命名下）。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 架构职责错位与双处挂载】L6-34 + `App.tsx:1739` + `AgentWorkspace.tsx:1713`**：`App.tsx` 在 `agentMode !== "advisor"` 时渲染一份，切回 `advisor` 时由 `AgentWorkspace` 内部再渲染一份，导致切换子区域时顶栏跳动并破坏状态保持。
  2. **【P2 硬编码职业子页签与“返回简历”】L9-19, L41-42**：写死 5 个求职任务和“返回简历”“定制简历”，无法适配通用 OS 应用。
- **更优替代方案**：提升至单一父容器渲染，且由当前激活的域插件声明子导航项。

#### 33. `apps/web/src/components/AgentTopBarStatus.tsx`
- **行数**：438 行
- **职责**：顶部状态药丸与下拉看板，显示当前活跃推理渠道（统一路由 / ChatGPT / Antigravity / Native CLI / API Key）、探测 API 连通性并跳转配置或工作台。
- **使用状态**：`ACTIVE`（由 `ResumeStudioHeader.tsx` 挂载；**注意 `App.tsx:1529` 的另一处挂载条件恒为假，属于死挂载分支**；8 个测试引用）。
- **目录重构规划**：迁至 `apps/web/src/os/model-hub/RuntimeStatusPill.tsx`，与 `AgentCompanion` 的 `probeProvider` 共享连通性探测缓存。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 重复主动探测与死挂载分支】L158-169 & `App.tsx:1529-1540`**：在未走托管账号通道时挂载即调用 `testLlmConnection`，与 `AgentCompanion.tsx:597` 重复发网探；且 `App.tsx:1529` 排除了全部 8 个页面导致该处 `<AgentTopBarStatus>` 永不渲染。
  2. **【P2 多处硬编码中文漏国际化】L63-64, L219, L333, L342-347, L351-352, L359, L430**：英文模式下仍直接显示 `"Ollama 本地"`, `"大模型"`, `"底座待确认"`, `"统一底座"`, `"本策略最近执行"`, `"刷新本账号底座状态（不调用模型）"` 等。
  3. **【P3 ARIA 菜单角色不合规】L319-434**：容器声明 `role="menu"` 但内部子按钮均无 `role="menuitem"` 且缺少键盘上下方向键支持。
- **更优替代方案**：删除 `App.tsx:1529-1540` 死分支；补全 `t()` 国际化；将下拉菜单改为标准 Popover (`role="dialog"`) 或完整 WAI-ARIA Menu。

#### 34. `apps/web/src/components/AgentVoiceInput.tsx`
- **行数**：381 行
- **职责**：`AgentCompanion` 集成的纯本机离线普通话语音输入控制器、触发按钮与按住说话/转写核对托盘（基于 Vosk WASM + AudioWorklet）。
- **使用状态**：`ACTIVE`（由 `AgentCompanion.tsx:87, 377, 1794, 1853` 使用）。
- **目录重构规划**：迁至 `apps/web/src/os/media/LocalVoiceInput.tsx`（并将底层 `InventoryDictation` 重命名为领域无关的 `LocalDictationEngine`，让 `AgentWorkspace` 也能复用）。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 `setPointerCapture` 未加异常处理】L303**：`event.currentTarget.setPointerCapture(event.pointerId)` 未用 `try/catch` 包裹（对比 `AgentSidebar.tsx:336`），在部分触摸/合成指针事件下会抛 `NotFoundError` 阻断 `voice.press()`。
  2. **【P2 硬编码中文普通话假设与漏翻译】L4, L61, L354**：直接导入职业盘点命名 `InventoryDictation`；L61 报错字符串 `"语音输入已失效"` 与 L354 `aria-label` 硬编码中文；交互完全绑定单语普通话模型，未预留多语种离线 ASR（如 Whisper.cpp / Moonshine）抽象。
- **更优替代方案**：为 `setPointerCapture` 加 `try/catch`；抽象通用 `OfflineSpeechProvider` 接口并在 `os/chat-engine/AgentComposerDeck` 统一提供给所有聊天入口。

#### 35. `apps/web/src/components/AgentWorkflowGuide.tsx`
- **行数**：75 行
- **职责**：侧边栏交互式聚光灯教程弹窗（基于 `SpotlightGuide`），含 8 节课程、安全示例练习与进度持久化。
- **使用状态**：`ACTIVE`（由 `AgentSidebar.tsx:489` 渲染；1 个测试引用）。
- **目录重构规划**：迁至 `apps/web/src/os/onboarding/AgentWorkflowGuide.tsx`，课程内容数据化并支持按域插件加载。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 全文件零国际化】L44-73**：标题、按钮、示例与提示 100% 硬编码中文，英文模式下完全未翻译。
  2. **【P2 求职简历示例写死】L57-61**：`lesson.id === "annotation"` 硬编码简历经历改写交互分支。
- **更优替代方案**：迁移全部文案至 i18n，将示例练习抽象为通用课程组件插槽。

#### 36. `apps/web/src/components/BetterMeAgentCenter.tsx`
- **行数**：105 行
- **职责**：导出 4 个核心组件：`AgentContinuityButton`、`AgentMemoryConsent`、`AgentModelControls` 及统一记忆/任务/历史/成长抽屉 `BetterMeAgentCenter`（经 `AgentSurface name="memory"` 门户进侧边栏）。
- **使用状态**：`ACTIVE`（被 `AgentCompanion`、`CareerCoachWorkspace`、`GlobalWorkspaceOverlays`、`ResumeWritingCopilot` 引用；5 个测试引用）。
- **目录重构规划**：拆分为 `os/agent-center/BetterMeAgentCenter.tsx`、`AgentMemoryConsent.tsx`、`AgentModelControls.tsx`，并把 `CareerCapabilityTask` 移出为域插件插槽。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 空闲时每秒全量重渲染】L68, L74**：只要 `shown === true`（记忆面板处于打开状态），即使 `snapshot.data.tasks` 中**没有任何 `running` 任务**，仍启动 `setInterval(() => setTick(Date.now()), 1000)`，每秒重渲整个 `BetterMeAgentCenter` 及全部子组件，并在每次 tick 重新执行全量消息过滤 `snapshot.data.messages.filter(...)`（L74）。
  2. **【P2 OS 中心硬编码依赖求职域组件 + 零国际化】L12, L22, L37-38, L80-104**：直接导入并渲染 `<CareerCapabilityTask />`（L91）；全部文案 100% 硬编码中文（未调用 `useUiPreferences()`），且导出 `URL.revokeObjectURL(url)` 在 L77 同步立刻调用（在部分 Safari/WebKit 版本下可能导致下载空文件或中断，应像 `StrategyBriefingCanvas.tsx:137` 延迟 revoke）。
- **更优替代方案**：仅在 `shown && hasRunningTask` 时启动 1s 计时器并将其隔离到 `<TaskElapsedTimer />`；接入 i18n；`CareerCapabilityTask` 改由域插件注册进任务视图。

#### 37. `apps/web/src/components/ChatGptAgentControls.tsx`
- **行数**：781 行
- **职责**：面向设置页/旧伴写面板的完整 ChatGPT 订阅账号授权管理卡片（基于 `@siwc/react`），支持多账号切换、模型选择、授权等待轮询、连接错误与限额恢复弹窗。
- **使用状态**：`ACTIVE`（被 `BetterMeAgentCenter.tsx:46`、`ResumeWritingCopilot.tsx`、`DesktopSettings.tsx` 挂载；1 个测试引用），与 `ChatGptComposerMenu.tsx` 存在**严重代码与状态机重复（`LEGACY_DUPLICATE` 特征）**。
- **巨石文件拆分方案（>=600 行，当前 781 行 -> 收口为 <=260 行视图层）**：
  1. `os/model-hub/useChatGptAccountController.ts`（与 `ChatGptComposerMenu` 共享 PKCE 登录、弹窗管理、1.5s 轮询、模型加载与 profile 切换逻辑，一次性消除两处 ~450 行重复代码）
  2. `os/model-hub/AgentNoticeBanner.tsx`（抽取 L46-101 为独立通用通知横幅）
  3. `os/model-hub/ChatGptAccountSettingsCard.tsx`（纯 UI 呈现层，<=240 行）。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 多账号存储越界】L173, L756**：欢迎弹窗已读标志直接读写全局 `localStorage` 而非 `privateStorage`。
  2. **【P2 过度创建 DOM MutationObserver 链】L196-206**：为从当前节点到 `document.body` 的每一层祖先都新建一个独立 `MutationObserver` 实例，而非复用单个 observer 或直接由 `DesktopSettings` 透传 `active` 属性。
  3. **【P3 可选字段用作 React `key`】L715**：`key={profile.issue.requestId}` 当 `requestId` 为 `undefined` 时失去稳定键意义。
- **更优替代方案**：提取共享 `useChatGptAccountController`，让 `ChatGptComposerMenu` 与设置页复用同一份连接与模型缓存。

#### 38. `apps/web/src/components/ChatGptComposerMenu.tsx`
- **行数**：1,990 行
- **职责**：输入框底部的全能多供应商/多账号模型切换菜单（涵盖 ChatGPT PKCE 套餐、Antigravity ACP、Claude Code / Codex / Gemini CLI / OpenCode 原生多槽位账号与已配置 API Key），同时导出 `QuotaAccountSwitchBar`（限流后一键切备用号）和 `composerPopoverPlacement`。
- **使用状态**：`ACTIVE`（被 `AgentCompanion.tsx:1858`、`AgentWorkspace.tsx:2760`、`ProjectUnderstandingPanel.tsx` 挂载；3 个测试引用）。
- **巨石文件拆分方案（>=600 行，当前 1,990 行 -> 拆分为 6 个 <=300 行模块）**：
  1. `os/model-hub/QuotaAccountSwitchBar.tsx`（抽取 L116-268，并改为读取共享账号 Store 避免多条错误消息并发 RPC 风暴）
  2. `os/model-hub/useAntigravityAcpController.ts`（抽取 L432-438, L536-543, L590-605, L646-658, L926-1026, L1262-1276）
  3. `os/model-hub/useNativeCliAccountsController.ts`（抽取 L441-469, L546-561, L607-621, L660-712, L1029-1218）
  4. `os/model-hub/useChatGptAccountController.ts`（与 `ChatGptAgentControls.tsx` 共享，抽取 L420-429, L570-588, L628-644, L714-756, L881-909, L1220-1260）
  5. `os/model-hub/ChatGptDirectPane.tsx`（抽取 L1431-1823：近 400 行内联 JSX）
  6. `os/model-hub/composer-placement.ts`（抽取 L351-381 与 `useLayoutEffect` 定位钩子）
  7. `os/model-hub/ModelComposerMenu.tsx`（主按钮与 Popover 胶水，<=220 行）。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P0 登录完成后自杀式中止刷新请求（严重竞态 Bug）】L677-712**：`useEffect` 依赖数组包含 `nativeLoginByProvider`（L712）；每次 1.2s 轮询收到状态后 L695 调用 `setNativeLoginByProvider(...)` 生成新对象引用，**立刻触发本 effect 的 cleanup 并调用 `controller.abort()`（L710）**！尤其是当 `nextStatus.state === "complete"` 时，L700 刚发出的 `refreshNativeProviders(controller.signal)` 在同一帧即被 `controller.abort()` 强制取消，导致界面卡在旧的未授权槽位状态！
  2. **【P0 源码注释泄漏创始人真实个人邮箱（PII）】L328**：JSDoc 注释直接写明个人邮箱 `<USER_EMAIL>`，不符合开源发布隐私安全规范。
  3. **【P1 死常量事件迫使消费端使用 DOM Hack】L72**：导出 `OPEN_MODEL_PICKER_EVENT = "betterme:open-model-picker"`，但本文件内完全未注册监听，迫使 `AgentWorkspace.tsx:699` 和 `AgentCompanion.tsx:485` 退化为 `.querySelector(".chatgpt-composer-trigger")?.click()`。
  4. **【P1 乐观提交失败无回滚】L968-976, L1070-1080**：`handleSelectAntigravityProfile` 和 `handleSelectNativeProfile` 先调用 `commit*Selection` 改写持久 selection，再异步发 RPC 切换槽位；若后端切换失败，UI 仍停留在失败槽位且未回滚。
  5. **【P1 多实例 `QuotaAccountSwitchBar` 引发 RPC 风暴】L141-155**：每条历史限流消息都会独立挂载 `QuotaAccountSwitchBar` 并并发拉取 3 个接口（`acpClient.state` + `client.state` + `nativeAccountsClient.listProviders`），5 条报错即触发 15 次重复请求。
- **更优替代方案**：建立单一全局 `ModelHubStore` 缓存三类供应商状态；修复 L677 effect（用 `ref` 保存 `nativeLoginByProvider`，仅依赖 `open || claudeLoginPending || codexLoginPending`，且完成后不传入轮询的 `controller.signal`）；移除 L328 真实邮箱；真正监听 `OPEN_MODEL_PICKER_EVENT`。

#### 39. `apps/web/src/components/OneOffAgentTask.tsx`
- **行数**：188 行
- **职责**：受控单次文本任务 / API 模型配置生成测试组件（`configurationProbe` 模式），严格按工作区根账和显式授权运行。
- **使用状态**：`ACTIVE`（由 `AgentCompanion.tsx:1287` 与 `AiConfigModal.tsx` 使用；1 个测试引用）。
- **目录重构规划**：迁至 `apps/web/src/os/agent-center/OneOffAgentTask.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 `configurationProbe` 模式下点击“新任务”清空固定测试句导致按钮永久禁用】L150 vs L144, L147**：当 `configurationProbe === true` 时输入框隐藏（只显示 `<pre>{prompt}</pre>`），点击 `"新任务 · 沿用总额度"` 却无条件执行 `onPromptChange("")`，若父组件将 `prompt` 绑定为受控态则会把固定探测句清空并触发 `!prompt.trim()` 锁死运行按钮。
  2. **【P2 渲染期重复 `JSON.stringify`】L48**：`const probeKey = JSON.stringify(probeRuntime)` 未放入 `useMemo`。
  3. **【P3 英文报错缺失与领域占位文案】L50, L58, L68, L88, L98, L103, L114, L120, L144**：多处异常兜底字符串硬编码中文；L144 placeholder 写死“岗位描述”。
- **更优替代方案**：L150 改为 `if (!configurationProbe) onPromptChange("");`；`probeKey` 改用 `useMemo`；统一所有异常提示经 `t()` 国际化。

#### 40. `apps/web/src/components/agent-icon-manifest.ts`
- **行数**：38 行
- **职责**：声明 8 种 Agent 运行时的图标资源路径、CC0 `simple-icons` 回退矢量与元信息。
- **使用状态**：`ACTIVE`（被 `AgentBrandIcon.tsx:3` 导入；1 个测试引用）。
- **目录重构规划**：迁至 `apps/web/src/os/media/agent-icon-manifest.ts`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 配置项被消费端覆盖成死配置】L26-32 vs `AgentBrandIcon.tsx:13-21`**：`claude-code`、`codex` 的 `generatedSrc` 实际被 `AgentBrandIcon` 内的硬编码 `officialAssets` 屏蔽；`deepseek-harness`、`pi`、`ollama` 的 `generatedSrc` 因 `source: "simple-icons-cc0"` 也永远不会被 `AgentBrandIcon.tsx:22` 读取。
- **更优替代方案**：将 `officialAssets` 并入 manifest 的 `primarySrc` / `fallbackSrc` 字段，删除无效 `generatedSrc` 字段。

#### 41. `apps/web/src/components/agent-visualizer/AgentExecutionVisualizer.tsx`
- **行数**：348 行
- **职责**：ACP 实时执行与运行后轨迹摘要可视化总控容器，整合阶段脉冲栏、耗时时钟、小螃蟹开关、推理链与工具时间线。
- **使用状态**：`ACTIVE`（由 `AgentCompanion.tsx:1408, 1530` 与 `AgentWorkspace.tsx:275, 2548` 共用；1 个测试引用）。
- **目录重构规划**：迁至 `apps/web/src/os/execution-visualizer/AgentExecutionVisualizer.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 实时态 10Hz 全子树重渲染】L148-156**：`live === true` 时每 100ms 触发 `setLiveNowMs(Date.now())`，带动整个 `PixelCrabCompanion` SVG、`ReasoningTracePanel` 和 `ToolCallTimeline` 每秒无谓重渲 10 次。
  2. **【P2 全局 `localStorage` 与多实例状态不同步】L22, L28, L201, L207**：未用 `privateStorage`；且 `sessionCrabCompanionEnabled` 是普通模块变量无订阅机制，在某条消息切换螃蟹开关不会同步更新当前页其他已挂载的 visualizer 实例。
  3. **【P3 领域词残留】L70**：`case "reading"` 硬编码 `"正在读取上下文与简历材料…"` / `"Reading resume & context…"`。
- **更优替代方案**：抽离 `<LiveElapsedTimer startedAtMs={...} />` 隔离 100ms 刷新；螃蟹开关接入 `useSyncExternalStore` + `privateStorage`；L70 改为领域中性文案 `"正在读取上下文与文件…"`。

#### 42. `apps/web/src/components/agent-visualizer/PixelCrabCompanion.tsx`
- **行数**：399 行
- **职责**：基于执行阶段、思考强度（星云模式）和上下文水位（正常/80% 冒汗/95% 告警）驱动的像素小螃蟹 SVG 剧场与上下文水位 HUD。
- **使用状态**：`ACTIVE`（由 `AgentExecutionVisualizer.tsx:312` 渲染）。
- **目录重构规划**：迁至 `apps/web/src/os/execution-visualizer/PixelCrabCompanion.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 未知上下文水位渲染虚假 12% 进度条】L391**：`style={{ width: `${contextPct ?? 12}%` }}` 在 `contextPct === null`（尚未拿到 token 统计）时仍画出一截 12% 绿色实心条，易误导用户认为上下文占用了 12%。
  2. **【P3 渲染优化缺失】L114**：未用 `React.memo` 包裹，受父组件 100ms 计时器牵连高频重渲 160+ 行 SVG 节点。
- **更优替代方案**：用 `memo` 包裹并避免把每 100ms 变化的 `elapsedLabel` 传入 SVG 剧场；`contextPct === null` 时渲染 0% 或待机虚线轨。

#### 43. `apps/web/src/components/agent-visualizer/ReasoningTracePanel.tsx`
- **行数**：136 行
- **职责**：可自动展开/完成后自动折叠为单行摘要的流式推理过程面板，支持推理节点列表与 token 计数。
- **使用状态**：`ACTIVE`（由 `AgentExecutionVisualizer.tsx:324` 渲染）。
- **目录重构规划**：迁至 `apps/web/src/os/execution-visualizer/ReasoningTracePanel.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P3 长推理流未自动滚底且未 `memo`】L117-133**：实时流式输出超过 `max-height: 196px` 时没有自动跟随滚到底部（用户只能看到最前面的节点），且受父级 100ms 计时器牵连反复重渲。
- **更优替代方案**：包裹 `React.memo`，流式态下在用户未主动上滚时自动保持 `scrollTop = scrollHeight`。

#### 44. `apps/web/src/components/agent-visualizer/ToolCallTimeline.tsx`
- **行数**：286 行
- **职责**：工具调用时间线（`compact` 手风琴折叠模式 / `wide` 双栏 Step Inspector + `J`/`K`/方向键切换）。
- **使用状态**：`ACTIVE`（由 `AgentExecutionVisualizer.tsx:335` 渲染）。
- **目录重构规划**：迁至 `apps/web/src/os/execution-visualizer/ToolCallTimeline.tsx`。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P2 越界索引展示错误步骤号】L108-109 vs L238**：`inspectedStep` 用 `Math.min(selectedIndex, toolCalls.length - 1)` 做了安全钳制，但 L238 直接显示 `#{selectedIndex + 1}` 未钳制，当列表缩短后的首帧会显示超出总数的序号（如 `#5`）。
  2. **【P3 中英文混排计数与固定英文头】L133, L236**：L133 `{toolCalls.length} step/steps` 与 L236 `Step Inspector` 未做中文化 `t()`。
- **更优替代方案**：统一计算 `const safeIndex = Math.min(selectedIndex, toolCalls.length - 1)` 并用于 L109 与 L238；包裹 `React.memo`。

#### 45. `apps/web/src/components/agent-visualizer/agent-execution-visualizer.css`
- **行数**：1,142 行
- **职责**：执行可视化器、小螃蟹像素舞台、推理面板与工具时间线的完整双主题（Light Sequoia / Dark Obsidian）与 Reduced-Motion 样式表。
- **使用状态**：`ACTIVE`（由 `AgentExecutionVisualizer.tsx:19` 导入）。
- **巨石文件拆分方案（>=600 行，当前 1,142 行 -> 拆分为 4 个 <=320 行模块）**：
  1. `os/execution-visualizer/visualizer-shell.css`（L1-329：令牌与顶部阶段脉冲栏）
  2. `os/execution-visualizer/pixel-crab.css`（L330-642：像素舞台与 8-bit keyframes）
  3. `os/execution-visualizer/reasoning-panel.css`（L643-777）
  4. `os/execution-visualizer/tool-timeline.css`（L778-1142：时间线、Step Inspector 与 reduced-motion）
- **发现的逻辑 / 样式 / 性能缺陷（精确 1-based 行号）**：
  1. **【P2 越界侵入外部组件选择器】L10-21**：`.agent-companion-chat-loading.is-visualizer-host` 属于 `AgentCompanion.tsx` 的容器样式，不应混写在通用可视化器样式中。
  2. **【P2 违背自身 GPU 合成约束的 `width` 过渡】L6 vs L630-632**：文件头声明仅做 GPU `transform + opacity` 动画，但 L631 对 `.bm-pixel-crab-ctx-fill` 做了 `transition: width 200ms ease`（触发布局重排），应改为 `transform: scaleX(...)`。
- **更优替代方案**：拆分 4 份 CSS，将 L10-21 迁回 `agent-companion.css`，进度条改用 `scaleX`。

#### 46. `apps/web/src/components/agent-visualizer/execution-state.ts`
- **行数**：680 行
- **职责**：纯函数状态机，负责将 `AgentExecutionEvent` 流归约为 `AgentExecutionState`、拆分推理节点、合并工具调用、计算上下文水位与生成持久化 `AgentExecutionSummary`。
- **使用状态**：`ACTIVE`（被 7 个源码文件引用；1 个测试引用）。
- **巨石文件拆分方案（>=600 行，当前 680 行 -> 拆分为 2 个 <=350 行纯模块）**：
  1. `os/execution-visualizer/execution-reducer.ts`（L1-500：核心类型与 `applyExecutionEvent` 状态归约）
  2. `os/execution-visualizer/execution-formatters.ts`（L502-680：摘要生成、上下文水位、时长格式化）
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 持续时间进位格式化 Bug（输出 `"1m 60s"`）】L677-679**：当 `ms = 119_600` 时，`minutes = Math.floor(119600 / 60000) = 1`，`seconds = Math.round(59.6) = 60`，最终返回 `"1m 60s"` 而非 `"2m 0s"`！
  2. **【P1 流式 `thought_delta` 引发 O(N²) 正则重拆】L248-251**：每收到一个 token 增量就将全文拼接后再对整段 `thoughtText` 重新执行多轮正则 `split` 与 `replace`，长推理链（数万字符）会在流式输出期间阻塞主线程。
  3. **【P2 缺省 `taskId` 时跳过序号去重】L188-196**：仅在 `event.taskId && state.taskId` 同时存在时校验 `event.seq <= state.lastSeq`，无 `taskId` 的同流乱序/重复事件会被重复追加。
- **更优替代方案**：L677 先计算 `const totalSeconds = Math.round(ms / 1000)` 再取 `Math.floor(totalSeconds / 60)` 与 `totalSeconds % 60`；L251 改为增量尾节点追加或延迟至 UI 渲染帧节流拆分。

#### 47. `apps/web/src/components/desktop/VorkStudioCard.tsx`
- **行数**：454 行
- **职责**：在桌面壁纸设置中调用本机 Apple Silicon Metal `vork` 光追渲染引擎，支持选择 3D 场景、定制立体铭牌文字与 OpenPBR 材质、一键设为壁纸或下载 PNG。
- **使用状态**：`ACTIVE`（由 `DesktopWallpaperSettings.tsx` 挂载）。
- **目录重构规划**：剥离为可选扩展包 `apps/web/src/extensions/vork-studio/VorkStudioCard.tsx`，由平台能力探测动态注册（非 macOS/无 `vork` 时不打入主设置包）。
- **发现的逻辑 / 状态 / 性能 / 安全缺陷（精确 1-based 行号）**：
  1. **【P1 长耗时 GPU 渲染缺少卸载/取消保护导致离页篡改壁纸】L147-185**：`handleStartRender` 无 `AbortController` 与 `mountedRef` 守卫；若用户在 10–30 秒光追渲染期间关闭设置窗口，渲染结束后仍会调用 `setRenderResult` 并自动执行 `applyBlobAsWallpaper` 静默替换桌面壁纸。
  2. **【P2 全文件零国际化 + 写死 2026 与求职文案】L36-79, L96, L209-440**：完全未接入 `useUiPreferences().t()`；写死 `"CRAFT · ARCHITECTURE · 2026"`、`"生成 3D 职业主页封面"` 以及 macOS Metal 专属文案，未给 Windows/Linux 开源用户提供优雅降级提示。
  3. **【P3 `loadStatus` 手动刷新未取消前序请求】L105, L228**：点击刷新按钮调用 `loadStatus()` 未传入/管理 `AbortController`。
- **更优替代方案**：引入 `renderAbortRef` 与 `mountedRef` 支持中途取消渲染；接入全量 i18n 并改为可选扩展模块懒加载。


---

## Batch 3 阶段总结：Autopilot Studio & Sandbox UI（#48–#62，共 15 文件 / 9,120 行）

### 1. 架构与产品定位核心诊断（面向开源通用桌面 Agent OS）

1. **“20-Node 自动化工坊”实为重度求职硬编码的只读监控与分派壳（并非通用 DAG 执行器）**：
   - `AutopilotStudioWorkspace.tsx`（2,246 行）+ `autopilot-nodes.ts`（374 行）+ `BlueprintMicroChamber.tsx`（548 行）将 20 个固定槽位（6×6 外环）、BOSS直聘 / LinkedIn / Careers 溯源、JD Guard、ATS 单页、STAR 提词 HUD、中国 5 城 7 级个税时薪测算与 4 款求职微应用写死在核心视图中；所谓“播放工序”（`AutopilotStudioWorkspace.tsx:368-374,2182-2193`）仅是 2.4s 定时切换高亮卡片的演示轮播，所有实质 AI 动作全部通过 `onAnalyzeOpportunity` 跳转回 `AgentWorkspace`。
   - 演进为通用桌面 Agent OS 应将其拆分为两层：**通用层** `WorkflowStudio`（接受插件注册的 DAG/Stage 定义与遥测） + `SandboxHost`（通用 capability-scoped iframe 微应用宿主 + QuickJS 编码实验台），**领域插件层** `career-autopilot-pack`（提供 20 节点拓扑、Offer/STAR 数据投影与配方）。
2. **大规模演进死代码沉淀（仅 `autopilot-studio.css` 就有 >1,400 行死 CSS）**：
   - `autopilot-studio.css`（2,547 行）完整残留了 **3 套已废弃历史版本的样式**：旧 1440×840 绝对定位原型 `.autopilot-studio-root` / `.autopilot-stage`（L996–1940，945 行，且 `scroll-perf.css:81,209` 与 `global-mobile.css:422` 仍残留引用）、旧非窗口化沙箱弹窗 `.autopilot-sandbox-modal*`（L1941–2079，138 行，`SandboxedAppHost` 已迁移至 `<DesktopWindow>`）、中间版机会流水线 `.studio-real-workspace` / `.studio-live-*`（L2272–2491,2541–2546，225 行），以及未使用的 `.bm-page-header*` / `.bm-status-pill*`（L148–239，92 行）和 5 个零引用 `@keyframes`（L2113–2170）。
   - `AutopilotAgentSprites.tsx` 导出 `AgentTotemIcon`（L120）与 `AgentMascotSprite`（L240）、`autopilot-nodes.ts` 导出 `AUTOPILOT_CARDS`（L340）与 `getNodeTagBadge`（L44），全仓仅被 `AutopilotStudioWorkspace.tsx` 盲目再导出，**零运行时/测试消费方**。
   - `AutopilotStudioWorkspace.tsx` 与 `AutopilotNodeInspector.tsx:3`、`autopilot-telemetry.ts:5` 存在反向类型循环依赖（均从 `../AutopilotStudioWorkspace` 回引 `StudioNode`）。
3. **本批次发现的关键逻辑 / 状态 / 安全 / 性能 Bug**：
   - **P0 逻辑失效 Bug（#16 投递追踪恒亮 `verified`）**：`autopilot-pipeline-mappers.ts:66` 将 `stage3D` 映射为中文 `"已收藏"`，而 `autopilot-stage-projector.ts:341` 判断 `job.stage3D !== "saved"`——中文永远不等于 `"saved"`，导致所有未投递的刚收藏岗位 #16 节点恒误报 `verified`！同理 `autopilot-stage-projector.ts:357` 用 `/面议|Undisclosed/i` 检测未披露薪资，而 `autopilot-pipeline-mappers.ts:78` 写入的是 `"未披露" / "Not disclosed"`，导致无薪资岗位 #19 节点同样恒误报 `verified`。
   - **P0 订阅泄漏 Bug（`SandboxCodingLab.tsx:67-71`）**：`useSyncExternalStore` 的 `subscribeIdentity` 为模块级稳定函数，只在首次订阅时绑定当时 `captureIdentityLease().signal` 的 `abort` 事件；当第 1 次账号切换导致旧 signal abort 后，React 不会重新调用 `subscribeIdentity`，**第 2 次及后续账号切换/登出将彻底失去响应**！
   - **P0 安全边界缺口**：
     - `AutopilotStudioWorkspace.tsx:1164-1171,1526` 与 `AutopilotNodeInspector.tsx:168-171` 将未做协议白名单校验的 `activeJob.sourceUrl` 直接绑定到 `<a href>`（存在 `javascript:` XSS 注入风险）。
     - `SandboxedAppHost.tsx:155-170` 允许带 `verified_star_cards` 权限的不可信微应用无确认、无限流反复触发 `workspace/syncStarHud`（`open: true`）强制弹窗；且 `L121` 未校验 `event.origin === "null"`。
     - `autopilot-stage-projector.ts:117-134` 的 `#06 JD Guard` 检测出 `display:none` 隐藏层后，仅剥离 `<tag>` 标签本身却**保留了隐藏元素内部的注入文本正文**，同时 `.replace(/<[^>]+>/g, " ")` 会破坏正常技术文本（如 `C# <T>`、`latency < 50ms and > 10k`）。
   - **P1 交互与性能 Bug**：
     - `CyberJobCard3D.tsx:206-218` + `AutopilotStudioWorkspace.tsx:143,2056,2059`：SWR 每 5s 刷新一次且传递内联回调破坏 `memo`，重渲染时 JSX 内联 `style={{ "--cyber-rx": "0deg", ... }}` 重置 rAF 写入的倾斜 CSS 变量，导致悬停 3D 卡每 5 秒闪跳回平；且 `L197` 未防护无效 `updatedAt`（直接抛 `RangeError` 崩溃）、`L48-64` 硬编码 `Asia/Shanghai` 时区、`L254,388` 在 3D `preserve-3d` 卡片正反面叠 `blur(28px)/blur(30px)` 严重拖慢 GPU 合成。
     - `SandboxedAppHost.tsx:64-75`：`useEffect` 将 `availableOffers`/`offers` 数组引用放入依赖，父级 SWR 刷新产生新数组引用时会瞬间清空用户的 `pendingDecision` 确认横幅、关闭 `pickerOpen` 甚至重置 `selectedIds`；且未导入 `autopilot-studio.css`（直接从 Dock 启动微应用时丢失样式）。
     - `BlueprintMicroChamber.tsx:28-29` & `CyberJobCard3D.tsx:403`：浅色模式对比度补偿判断 `agent.id === "opus-5.5"` 是死分支，因 `autopilot-agent-resolver.ts:186` 已将 `kernel.id` 覆盖为 `iconId`（`"claude-code"` 等）。
     - `autopilot-agent-resolver.ts:365,417`：`antigravity-acp` 与 `native-cli` 未检查 `localRuntime.online` / 本机可用性即报告 `ready: true`；`L148` 对 `config.model.trim()` 漏做空值兜底。
     - `AutopilotInlinePanels.tsx:193-200,275`：`setSecondsLeft` updater 内嵌套 `setTimerRunning(false)`（违反纯 updater），且倒计时归零后点击播放无法自动重置。

---

### 2. Batch 3 File-by-File Ledger（#48–#62）

#### #48 `apps/web/src/components/AutopilotStudioWorkspace.tsx`
- **行数**：2,246 行
- **职责**：20 节点求职自动化环流工坊主工作区 + 中央 4×4 控制台（Flow/Inspector）+ 节点 #01/#06/#10/#11/#13/#18/#19/#20 内联视图 + 3D 机会金库 + 微应用编译与权限门禁弹窗。
- **使用状态**：`ACTIVE`（由 `apps/web/src/app-shell/workspace-preload.ts` 懒加载；被 6 个测试引用；另被 `AutopilotNodeInspector.tsx` 和 `autopilot-telemetry.ts` 反向 type-import 构成循环边）。
- **目录重构与拆分方案（>=600 行强制拆分）**：
  - 迁出扁平 `components/`，拆分为通用工作流外壳 `apps/web/src/features/workflow-studio/` + 求职插件 `apps/web/src/features/career/autopilot-pack/`：
    1. `AutopilotStudioWorkspace.tsx`（~180 行）：数据加载与状态壳（移除顶部 L105-115 死再导出，消除循环依赖）。
    2. `AutopilotTopBar.tsx`（~200 行）：身份胶囊、岗位队列切换、遥测胶囊、主题与设置按钮。
    3. `AutopilotRingStage.tsx`（~220 行）：6×6 环形槽 / 窄屏横滑轨道与聚焦光标。
    4. `AutopilotCentralConsole.tsx`（~240 行）：控制台顶栏、Tab 切换、展开/还原与状态底栏。
    5. `AutopilotFlowView.tsx`（~240 行）：驾驶舱摘要条、当前目标岗位卡与能力流程列表。
    6. `inspectors/` 目录拆分独立节点视图：`AgentKernelInspector.tsx`（#01）、`ProvenanceInspector.tsx`（#10）、`ResumeTailorInspector.tsx`（#11）、`AtsLayoutInspector.tsx`（#13）、`CompensationSimInspector.tsx`（#19）、`SandboxWorkshopInspector.tsx`（#20）。
    7. `AutopilotVault3DView.tsx`（~140 行）：3D 机会金库网格与空状态。
    8. `AutopilotControlDock.tsx`（~160 行）：底部控制 Dock。
- **缺陷与精确行号**：
  - `L105-115`：再导出零使用符号（`AgentTotemIcon`、`AgentMascotSprite`、`AUTOPILOT_CARDS`、`getNodeTagBadge`）并诱发循环依赖。
  - `L143, L145`：已监听 `betterme:opportunities-updated` 与 `storage` 事件（L146-155），仍开启 5s / 8s 无条件 SWR 轮询（导致后台网络/重渲染噪音）。
  - `L176, L187-189, L237, L2007`：4 个死 props（`_targetQuery`/`_onOpenApp`/`_onNavigateToDraft`/`_onClose`）及永远不可达的 `workspaceMode === "split"` 分支。
  - `L269`：`activeJobId` 仅在初始 `useState` 读取 `initialOpportunityId`，缺少同步 `useEffect`，在 `<KeepAliveSlot>` 下切换外部跳转岗位不生效。
  - `L294, L1233`：`studioNodes[activeNodeIdx]!` 与 `setActiveNodeIdx(item.id - 1)` 强耦合 1..20 连续数组下标。
  - `L356`：`factBase?.profile?.targetRoles?.[0]?.zh` 未兼容英文 `.en`，英文界面仍输出中文目标角色。
  - `L451-476, L2239`：关闭权限弹窗未清理 `pendingArtifact` / `pendingBuild.current`，且卸载时未中止挂起的编译请求。
  - `L525-527`：`active === false` 时直接早退返回空 `<div hidden>`，卸载整个内部子树（含 `SandboxCodingLab` 未保存表单与滚动位置），破坏 `<KeepAliveSlot>`。
  - `L794`：`window.innerWidth <= 820` 判断与 CSS `@container studio (max-width: 840px)` / `@container desktop-content (max-width: 760px)` 脱节，宽屏分屏窄窗时点击节点不会 `scrollIntoView`。
  - `L1164-1171, L1526`：未校验协议白名单即渲染 `<a href={activeJob.sourceUrl}>`，存在 `javascript:` 协议注入风险。
  - `L1568-1591`：城市按钮标签硬编码 5 城三元链，新增城市将静默回落显示为 `"杭州" / "HZ"`。
  - `L1958`：未排除 `id === 18`，导致 #18 同时渲染 `AutopilotStarDrillPanel` 与 `AutopilotNodeInspector`，出现**两个重复的 STAR HUD 呼出按钮**。
  - `L2027, L2044-2048`：标称“切换 3D 环视轮播（3D carousel）”仅将 4 列网格改为 2 列网格，并无轮播能力。
  - `L2056, L2059`：在 `.map()` 中传递内联箭头函数 `onToggleFlip` / `onInspectInStudio`，彻底破坏 `memo(CyberJobCard3D)`。
- **更优方案**：改为数据驱动的通用 `WorkflowStudio`（接受注册的 `StagePack` 节点与自定义 Inspector 注册表）；用事件驱动刷新替代 5s 轮询；用 URL 安全工具函数 `toSafeHttpUrl()` 清洗所有外链；将 `active === false` 改为仅暂停定时器与展示 `hidden` 样式而不卸载子树。

#### #49 `apps/web/src/components/SandboxCodingLab.tsx`
- **行数**：214 行
- **职责**：本地 Ollama + QuickJS 隔离编码实验台（输入合成目标/固定 JSON 用例，显式授权单轮或连续修复，按 `revision` 防乱序回滚，按身份租约隔离数据）。
- **使用状态**：`ACTIVE`（由 `AutopilotStudioWorkspace.tsx:34` 引入；有独立测试 `tests/sandbox-coding-lab.test.tsx`）。
- **目录重构建议**：移至 `apps/web/src/features/sandbox/SandboxCodingLab.tsx`（属于通用 Agent OS 沙箱能力，可从 `Autopilot` 独立出入口）；将 `SYNTHETIC_RECIPES`（L9-63）抽为可注入的领域配方列表。
- **缺陷与精确行号**：
  - `L67-71`（**P0 租约切换订阅失效**）：`subscribeIdentity` 是稳定顶层函数，仅在挂载时监听首次 `captureIdentityLease().signal` 的 `abort`；第 1 次账号切换 abort 后 React 不会重新调用 `subscribeIdentity`，**第 2 次切换/登出后组件不再重挂载或清理旧账号视图**！
  - `L90`：硬编码默认本地模型 `"gemma4:e2b-it-qat"`，未读取已安装 Ollama 模型列表。
  - `L123-124`：轮询 `.catch(() => {})` 静默吞掉宿主断连错误，且 `settledAction.current` 竞态可能丢弃最新状态。
  - `L136`：`validate()` 在组件每次渲染（包括查看运行中任务时的 1.1s 轮询滴答）都同步执行 `JSON.parse(fixtures)`（最高 70KB）+ Zod 校验，应仅在 `!task` 时通过 `useMemo` 计算。
  - `L149, L153`：`client[kind](id, revision)` 与错误恢复 `client.get(id)` 未传入 `scope.lease.signal`。
  - `L65-214`：整段代码被压缩为极限单行排版，严重降低可读性与 review 效率。
- **更优方案**：在 `lib/identity.ts` 提供持久化的 identity-change 事件订阅器供 `useSyncExternalStore` 使用（而非监听单次 AbortSignal）；使用 `useMemo` 懒校验创建表单；默认模型从 Ollama 运行时拉取。

#### #50 `apps/web/src/components/SandboxedAppHost.tsx`
- **行数**：414 行
- **职责**：基于 `<DesktopWindow>` 与 `<iframe sandbox="allow-scripts">`（无 `allow-same-origin`）运行本地编译微应用，执行 Scope + 单条记录粒度授权过滤与 JSON-RPC 2.0 双向通信及 HITL 决策确认。
- **使用状态**：`ACTIVE`（由 `DesktopShell.tsx` 挂载；对应测试 `tests/sandboxed-app-host.test.tsx`）。
- **目录重构建议**：移至 `apps/web/src/features/sandbox/SandboxedAppHost.tsx`，抽离求职专属投影/RPC 到插件注册表，使其成为通用 Agent OS 微应用运行时容器。
- **缺陷与精确行号**：
  - `L64-75`（**P1 状态被父级刷新重置**）：`useEffect` 依赖列表包含 `availableOffers` 与 `offers`；父级 SWR 轮询每次生成新数组引用都会触发该 effect，强制关闭 `pickerOpen`、清空用户正在审阅的 `pendingDecision` 确认栏，并在 `authorizedRecordIds === undefined` 时清空 `selectedIds`。
  - `L87-116, L125-128, L407`：`onLoad` 调用 `pushAuthorizedProjection()` -> `setBridgeStatus("connected")` -> 触发 `L112-116` effect 立即重复发送第 2 次 `ui/initialize` -> iframe 发 `ui/ready` 又发第 3 次。
  - `L121`：仅检查 `event.source === iframeRef.current.contentWindow`，未额外断言 `event.origin === "null"` 防御异常导航。
  - `L142`：`selectedOffers.slice(0, 20)` 静默截断校验列表，授权超过 20 条记录时第 21 条的合法决策会被无提示静默丢弃。
  - `L155-170`（**安全边界缺口**）：`workspace/syncStarHud` 无需用户确认、无节流限频即可由不可信微应用反复调用 `open: true` 强弹全局置顶 HUD。
  - `L176-189, L191-196`：同时拥有 offers 与 starCards 两种 scope 时共用扁平 `selectedIds: string[]`，存在跨实体 ID 碰撞风险。
  - `L223, L271, L408`：依赖 `.autopilot-sandbox-origin-tag` / `.autopilot-sandbox-body` / `.autopilot-sandbox-iframe` 样式，但**未导入 `autopilot-studio.css`**；用户从 Dock 直接打开微应用时样式缺失。
  - `L351`：空状态文案硬编码求职术语（岗位与投递 / 简历工作室）。
- **更优方案**：将 `availableOffers`/`offers` 移出 reset effect（仅在 `app.appId` 变更时重置本地 UI 状态）；为 `SandboxedAppHost` 建立独立 `sandbox-host.css` 并直接导入；为 `syncStarHud` 增加用户手势/节流守卫；将投影与 RPC 方法抽象为通用 `SandboxCapabilityPlugin` 接口。

#### #51 `apps/web/src/components/autopilot-studio.css`
- **行数**：2,547 行
- **职责**：AutopilotStudioWorkspace、CyberJobCard3D 及部分 SandboxedAppHost 的样式表。
- **使用状态**：`ACTIVE`（仅被 `AutopilotStudioWorkspace.tsx:82` 导入），但**内部约 55%（>1,400 行）为 grep 证实的彻底死 CSS**。
- **目录重构与拆分方案（>=600 行强制拆分）**：
  1. **直接删除 >1,400 行死代码**：
     - `L148-239`（92 行）：`.studio-workshop .bm-page-header*` 与 `.bm-status-pill*`（`AutopilotStudioWorkspace` 未渲染 `PageHeader`/`StatusPill`）。
     - `L996-1940`（945 行）：废弃的 1440×840 原型样式 `.autopilot-studio-root` / `.autopilot-stage` / `.ap-*`（零 TSX/HTML 使用；同步清理 `scroll-perf.css:81,209` 与 `global-mobile.css:422` 孤儿引用）。
     - `L1941-2079`（138 行，除 `L2006-2016` `.autopilot-sandbox-origin-tag`）：废弃的 `.autopilot-sandbox-modal` / `-window` / `-header` / `-btn` / `-close`。
     - `L2113-2128, L2144-2170`：5 个零引用 `@keyframes`（`ap-bar-pulse-1..4`, `ap-glow-pulse`, `ap-spotlight-breathe*`, `ap-rover-float`）。
     - `L2272-2491, L2541-2546`（~225 行）：废弃的 `.studio-real-workspace` / `.studio-live-*`。
  2. **按职责拆分为 5 个语义样式文件（总计 <750 行）**：
     - `features/autopilot/styles/tokens.css`（~100 行，用语义变量替换 `--ap-tone-1..40`）
     - `features/autopilot/styles/ring-stage.css`（~250 行，合并三份重复响应式规则）
     - `features/autopilot/styles/console-dock.css`（~220 行，去 `!important` 战争）
     - `features/autopilot/styles/cyber-card-3d.css`（~110 行）
     - `features/sandbox/styles/sandbox-host.css`（~30 行，由 `SandboxedAppHost.tsx` 直接导入）
- **缺陷与精确行号**：
  - `L307-418, L531-811, L2263-2270`：超过 100 处 `!important` 与 `html .studio-workshop button...` 畸高优先级补丁。
  - `L511`：`.studio-dock__panel` 使用 `backdrop-filter: blur(18px)`（虽 L1954 有 reduced-transparency 回退，仍增加合成开销）。
  - `L685-769` vs `L814-862` vs `L2493-2540`：三处几乎完全复制粘贴的 `.studio-ring-grid` / `.studio-nodes-track` 窄屏布局，且卡片宽度相互矛盾（`154px` @ L734 vs `150px` @ L851/L2530）。
  - `L2173-2262`：40 个无语义编号变量 `--ap-tone-1`..`--ap-tone-40`，维护成本极高。

#### #52 `apps/web/src/components/sandbox-coding-lab.css`
- **行数**：25 行
- **职责**：`SandboxCodingLab` 的样式表。
- **使用状态**：`ACTIVE`（由 `SandboxCodingLab.tsx:5` 导入）。
- **目录重构建议**：随 `SandboxCodingLab.tsx` 迁至 `apps/web/src/features/sandbox/sandbox-coding-lab.css` 并按标准多行格式展开。
- **缺陷与精确行号**：
  - `L8`：`.coding-actions` 未加 `.coding-lab` 作用域前缀，存在全局样式污染风险。
  - `L1-14`：整文件为无换行压缩格式，难以 review 与局部修改。

#### #53 `apps/web/src/components/autopilot/AutopilotAgentSprites.tsx`
- **行数**：354 行
- **职责**：定义 4 套历史预置 Agent 内核色板配置 `AGENT_KERNELS` 及自定义 SVG 组件 `AgentTotemIcon`、`AgentMascotSprite`。
- **使用状态**：`PARTIALLY_UNUSED / LEGACY_DUPLICATE`（仅 `AGENT_KERNELS` 与 `AgentKernelConfig` 被 `autopilot-agent-resolver.ts` 借用作为色板模板；**`AgentTotemIcon`（L120-235）与 `AgentMascotSprite`（L240-354）全仓 grep 确认零使用**，已被 `StudioRuntimeIcon` 取代）。
- **目录重构建议**：删除未使用的 `AgentTotemIcon` / `AgentMascotSprite`（234 行死代码）；将剩余 4 组调色板提炼为纯语义 `autopilot-kernel-palettes.ts`（~40 行）并迁入 `features/autopilot/`。
- **缺陷与精确行号**：
  - `L26-115`：保留虚构/陈旧版本与个人硬件文案（L33 `v2.1.104`、L37 `claude-opus-5.5-202611`、L97 `RTX 4060`、L91 `Workday ATS DOM`）。
  - `L133, 139, 162, 185, 213, 278`：SVG `<radialGradient>` / `<linearGradient>` 使用静态全局 ID，多实例渲染将发生 ID 冲突。
  - `L240-354`：`AgentMascotSprite` 对非 4 个旧 ID（如 `claude-code`、`codex`、`betterme`）无任何回退渲染。

#### #54 `apps/web/src/components/autopilot/AutopilotInlinePanels.tsx`
- **行数**：384 行
- **职责**：节点 #06 `AutopilotJdGuardPanel`（纯本地 JD 零宽字符/隐藏标记/逆向提示注入净化台）与节点 #18 `AutopilotStarDrillPanel`（基于 FactBase 的中英 STAR 内联对练舱与 2 分钟倒计时）。
- **使用状态**：`ACTIVE`（由 `AutopilotStudioWorkspace.tsx:41` 导入）。
- **目录重构建议**：`AutopilotJdGuardPanel` 概念极具通用 Agent OS 价值，建议抽象为通用 `PromptInjectionSanitizerPanel` 放至 `features/security/`；`AutopilotStarDrillPanel` 移至 `features/career/autopilot-pack/`。
- **缺陷与精确行号**：
  - `L33`：`handleCopyClean` 的 `window.setTimeout(() => setCopied(false), 1800)` 未存 ref 且组件卸载时不清理，连续点击还会被旧定时器提前重置。
  - `L193-200`（**React 反模式**）：在 `setSecondsLeft((prev) => ...)` 纯 updater 内部调用副作用 `setTimerRunning(false)`（StrictMode 下重复触发且违背 React 规范）。
  - `L275`：倒计时归零（`secondsLeft === 0`）后点击播放按钮，1 秒后立即停回 0，未自动复位到 120 秒。
  - `L183`：`drillLang` 仅初始化一次，全局切换 `locale` 后不同步更新。
- **更优方案**：倒计时归零用独立 `useEffect` 或在点击播放时判断 `if (secondsLeft === 0) setSecondsLeft(120)`；用 `useRef` 管理复制提示定时器并在 unmount 清理。

#### #55 `apps/web/src/components/autopilot/AutopilotNodeInspector.tsx`
- **行数**：280 行
- **职责**：各节点通用的 AgentTaskKernel 运行时遥测面板、当前岗位原文信号切片、投递/快照账本、阶段匹配任务列表与快捷操作。
- **使用状态**：`ACTIVE`（由 `AutopilotStudioWorkspace.tsx:40` 导入；被 1 个测试引用）。
- **目录重构建议**：移至 `features/autopilot/inspectors/AutopilotNodeInspector.tsx`，拆分出通用任务遥测子卡片供 Agent OS 复用。
- **缺陷与精确行号**：
  - `L3`：**循环类型依赖**——从 `../AutopilotStudioWorkspace` 导入 `type { StudioNode }`，应直接从 `./autopilot-nodes` 导入。
  - `L168-171`：未做 URL 协议白名单校验即渲染 `<a href={activeJob.sourceUrl}>`（XSS 隐患）。
  - `L188-189`：在 `t(zh, en)` 两个参数中重复执行 `matchedTasks.filter(...)`（JS 急求值导致每次渲染双倍遍历）。
  - `L215`：`t(...TASK_STATUS[task.status])` 未做兜底，后端若扩展新状态枚举将直接抛出 `TypeError: undefined is not iterable` 导致白屏。
  - `L246-257`：在节点 #18 下与 `AutopilotStarDrillPanel.tsx:373-380` 重复渲染 STAR HUD 按钮。

#### #56 `apps/web/src/components/autopilot/BlueprintMicroChamber.tsx`
- **行数**：548 行
- **职责**：20 张外环卡片下半部的微缩 SVG 蓝图舱（19 种 `vizType` 矢量拓扑 + 4 态真实回执指示灯）。
- **使用状态**：`ACTIVE`（由 `AutopilotStudioWorkspace.tsx:97` 导入）。
- **目录重构建议**：移至 `features/career/autopilot-pack/BlueprintMicroChamber.tsx`；将其改为按 `vizType -> Renderer` 映射表注册，而非 400 行连续 `&&` JSX 块。
- **缺陷与精确行号**：
  - `L28-29`（**死分支导致浅色对比度缺陷**）：`agent.id === "opus-5.5" ? "#B45309" : agent.primaryHex` 永远为 `false`（`autopilot-agent-resolver.ts:186` 已将 `kernel.id` 覆写为 `"claude-code"` 等 `iconId`），浅色主题下 Claude Code 仍渲染低对比度亮琥珀色 `#F59E0B`。
  - `L17`：虽包了 `memo()`，但父组件传入的 `agent` 对象（来自 `resolvedAgent.kernel`）及 `t` 在多状态刷新时产生新引用，导致 20 张卡片全量 SVG 重渲染。
  - `L538`：`stageStatus === "attention"` 时即使非聚光卡片也开启 `animate-pulse`。
  - `L116-506`：所有蓝图内嵌硬编码求职英文/中文标签（`FACTBASE`、`GH / LV`、`SR / WD`、`1 page · A4`、`S → A → I → Offer`、`7级个税模型`），无法复用于通用 Agent 工作流。

#### #57 `apps/web/src/components/autopilot/CyberJobCard3D.tsx`
- **行数**：513 行
- **职责**：3D 机会金库中的立体卡片，支持 rAF 阻尼指针 3D 倾斜、光斑追踪、180° 正反翻转及 `inert` 无障碍管理。
- **使用状态**：`ACTIVE`（由 `AutopilotStudioWorkspace.tsx:98` 导入；4 个文件 type-import `JobPipelineItem`）。
- **目录重构建议**：将纯数据类型 `JobPipelineItem` 抽至 `features/career/autopilot-pack/types.ts`（打破 4 个文件跨组件引用 UI 文件类型）；将通用 3D 翻转倾斜容器抽为 `design-system/TiltFlipCard3D.tsx`（去除业务字段）。
- **缺陷与精确行号**：
  - `L206-218` + `AutopilotStudioWorkspace.tsx:143,2056,2059`（**P1 动画回跳 Bug**）：`applyTiltVars`（L91-99）通过 DOM `style.setProperty` 驱动倾斜，但 React 每次重渲染都会用 JSX `style={{ "--cyber-rx": "0deg", ... }}` 将其强行清零；因父组件每 5s SWR 轮询且传内联回调破坏 `memo`，悬停卡片会周期性闪跳复位。
  - `L197`（**崩溃风险**）：`format(new Date(job.updatedAt))` 未校验 `Number.isNaN(date.getTime())`，遇到空或异常时间戳将直接抛出 `RangeError` 导致 3D 金库崩溃。
  - `L48-64`：硬编码 `timeZone: "Asia/Shanghai"`，忽略用户本机时区。
  - `L175`：在每次 `pointermove` 回调中调用 `window.matchMedia(...)`，高频触发媒体查询对象分配。
  - `L254, L388`：在 `preserve-3d` 3D 翻转卡片正反面叠加 `backdropFilter: "blur(28px) saturate(190%)"` / `blur(30px)`，多卡滚动/翻转时引发严重 GPU 合成卡顿与 Safari 背面闪烁，且未响应 `prefers-reduced-transparency`。
  - `L403`：同 `BlueprintMicroChamber.tsx:28`，`agent.id === "opus-5.5"` 为死分支，浅色模式下对比度补偿失效。

#### #58 `apps/web/src/components/autopilot/autopilot-agent-resolver.ts`
- **行数**：581 行
- **职责**：按 5 级优先级（同步中 -> 统一原生路由 -> ChatGPT / Antigravity / Native CLI -> 已配置 API/Ollama -> 独立回退）解析 Autopilot 当前生效 Agent 身份、就绪度与视觉配置。
- **使用状态**：`ACTIVE`（由 `AutopilotStudioWorkspace.tsx:80` 导入；有单元测试 `tests/autopilot-agent-resolver.test.ts`）。
- **目录重构建议**：应与 `apps/web/src/lib/agent-task-runtime.ts` 的 `selectAgentTaskRuntime` 合并为单一真相源（`lib/agent-runtime-identity.ts`），仅由 UI 层补充图标与主题色映射，杜绝“展示 Agent 与真实执行 Agent 漂移”。
- **缺陷与精确行号**：
  - `L148`：`config.model.trim()` 未做空值保护（L133 使用了 `config.model || ""`，此处遗漏），`model` 为 `undefined` 时将抛 `TypeError`。
  - `L186`：将 `kernel.id` 覆写为 `fields.iconId`（如 `"claude-code"`），直接导致 `BlueprintMicroChamber.tsx:28` 和 `CyberJobCard3D.tsx:403` 的 `agent.id === "opus-5.5"` 浅色对比度分支失效（应直接透传 `lightAccentHex`）。
  - `L365`：`antigravity-acp` 仅以 `Boolean(modelTag)` 判定 `ready: true`，忽略 `localRuntime.online === false`。
  - `L417`：`native-cli` 仅以 `Boolean(resolved.runtimeId)` 判定 `ready: true`，即使本机 Host 离线或 CLI 未安装仍误报 `"本机 CLI 就绪"`。
  - `L15, L96-118`：强耦合 `AutopilotAgentSprites.tsx` 中的 4 个旧硬编码内核键名，间接把死 SVG 组件拉入依赖图。

#### #59 `apps/web/src/components/autopilot/autopilot-nodes.ts`
- **行数**：374 行
- **职责**：定义 6×6 外环 20 物理槽位 `PERIMETER_20_SLOTS`、20 个求职流水线节点 `STUDIO_20_NODES`、历史兼容导出 `AUTOPILOT_CARDS`、`getNodeTagBadge` 与英文覆盖表 `localizeStudioNode`。
- **使用状态**：`ACTIVE`（由 `AutopilotStudioWorkspace.tsx:90` 导入），其中 **`AUTOPILOT_CARDS`（L340）与 `getNodeTagBadge`（L44-74）全仓 grep 零使用**。
- **目录重构建议**：移至 `features/career/autopilot-pack/nodes.ts` 作为求职工作流插件清单，删除死导出与废弃字段。
- **缺陷与精确行号**：
  - `L44-74, L340`：死代码导出 `getNodeTagBadge` 与 `AUTOPILOT_CARDS`（无任何调用方）。
  - `L37-38`：`latency` 与 `tokens` 字段从未在当前 UI 渲染（历史残留）。
  - `L88..335`：`cmdDetail` 全部硬编码英文，未被 `localizeStudioNode`（L365-374）本地化，却在 `AutopilotNodeInspector.tsx:76` 直接渲染给中文用户。
  - `L321`：`cmdTitle: "decision.simulate_hourly(tax_assumption=0.88)"` 与实际 7 级累进个税模型严重不符。

#### #60 `apps/web/src/components/autopilot/autopilot-pipeline-mappers.ts`
- **行数**：98 行
- **职责**：将 `Opportunity` 领域对象映射为 Autopilot 专用的 `JobPipelineItem` 及阶段文案。
- **使用状态**：`ACTIVE`（由 `AutopilotStudioWorkspace.tsx:99` 导入）。
- **目录重构建议**：移至 `features/career/autopilot-pack/mappers.ts`。
- **缺陷与精确行号**：
  - `L66`（与 `autopilot-stage-projector.ts:341` 联动导致 **P0 Bug**）：`stage3D` 存入中文值（如 `"已收藏"`）而非英文枚举 `"saved"`，导致下游 `job.stage3D !== "saved"` 恒为 `true`；且 `formatNodeFlowSummary`（`autopilot-stage-projector.ts:443`）将其直接拼入英文文案造成中英混杂。
  - `L78`（与 `autopilot-stage-projector.ts:357` 联动导致 **P1 Bug**）：空薪资回退为 `"未披露" / "Not disclosed"`，与下游 `/面议|Undisclosed/i` 不匹配。
  - `L47-49, L58`：3 个不可达历史阶段键（`"简历润色中"` 等）及元组第 2 元素永远未被读取。
  - `L64-66`：未对 `workMode` / `employmentType` / `stage` 做缺失键兜底，异常脏数据会触发 `undefined[0]` 崩溃。
  - `L79-80, L88-89`：沿用旧原型的错位字段名（`annualTotal` 实际存 `sourcePlatform`，`workHours` 实际存办公模式+招聘类型，`collectedIn3D`/`isNewMint` 为无用常量）。

#### #61 `apps/web/src/components/autopilot/autopilot-stage-projector.ts`
- **行数**：468 行
- **职责**：纯投影引擎：本地 JD 注入清洗（`scanAndSanitizeJdText`）、外企岗位原文信号切片（`extractActiveJobSignalSlice`）、20 节点 4 态实证状态机（`computeNodeStageStatus`）及能力流程摘要生成（`formatNodeFlowSummary`）。
- **使用状态**：`ACTIVE`（被 Autopilot 4 个组件与 1 个测试引用）。
- **目录重构建议**：将 `scanAndSanitizeJdText` 抽为通用 `packages/security/prompt-sanitizer.ts`（并修复隐藏层剥离漏洞）；其余求职节点投影移至 `features/career/autopilot-pack/stage-projector.ts`。
- **缺陷与精确行号**：
  - `L341`（**P0 逻辑 Bug**）：`job.stage3D !== "saved"` 恒为 `true`（`stage3D` 为中文 `"已收藏"`），导致 #16 节点恒亮 `verified`；应改为 `job.sourceJob.application.stage !== "saved"`。
  - `L357`（**P1 逻辑 Bug**）：`!/面议|Undisclosed/i.test(job.salary)` 未匹配 `"未披露"` 与 `"Not disclosed"`，且应直接检测 `Boolean(job.sourceJob.salaryText?.trim())`！
  - `L117-134`（**安全漏洞**）：检测到 `display:none`/`font-size:0` 隐藏样式后，仅用 `.replace(/<[^>]+>/g, " ")` 剥离 HTML 标签本身而**放行了隐藏标签内部的文本内容**；且该宽泛正则会误伤正文中的 `<T>`、`latency < 50ms and > 10k`。
  - `L173-177`：`taskMatchesActiveJob` 对 `>=2` 字符的公司名/岗位名做子串 `.includes()` 匹配，短名（如 `AI`/`Go`/`IT`）会跨岗位误关联，应匹配结构化 `opportunityId`。
  - `L317`：硬编码中文备注魔法字符串 `notes.includes("[沙箱决胜台确认")`，英文或编辑备注后即失效。
  - `L443`：英文模式下直接插值中文 `job.stage3D`（输出 `"Stage: 已收藏"`）。
  - `L461-464`：硬编码微应用数量 `"4"` 而非动态读取模板表长度。

#### #62 `apps/web/src/components/autopilot/autopilot-telemetry.ts`
- **行数**：74 行
- **职责**：请求本机 Host 的 `/api/v1/agent/tasks/summary` 与 `fetchUsage()`，并将节点 `tag` 映射到内核任务 `kind`。
- **使用状态**：`ACTIVE`（跨工作区高频复用：除 Autopilot 外还被 `ContinuityHomeWorkspace.tsx` 与 `desktop-live-telemetry.ts` 引入）。
- **目录重构建议**：作为跨工作区共享服务，不应深藏于 `components/autopilot/`；应提升至 `apps/web/src/services/agent-telemetry-client.ts`，将求职专属 `NODE_KIND_MAP` 留在 `features/career/autopilot-pack/`。
- **缺陷与精确行号**：
  - `L5`：**循环类型依赖**——回引 `../AutopilotStudioWorkspace` 中的 `StudioNode`。
  - `L35`：缺失连接配置时静默回退到硬编码明文 Token `"better-me-agent-token"`。
  - `L37-40`：未将 `lease.signal` 与 `AbortSignal.timeout(5_000)` 组合（`AbortSignal.any`），账号切换时在途请求不会被即时中止。
  - `L53-66`：`NODE_KIND_MAP` 将多个不同节点映射到相同 `tag`（如 #02/#03/#04/#05 共用 `SOURCING`），导致节点粒度任务展示失真，且硬编码全套求职 `kind` 枚举。


---

## Batch 4 阶段总结：Career & Studio 业务与信任组件群（#63–#93，共 31 文件 / 4,845 行）

### 1. 架构与产品定位核心诊断（面向开源通用桌面 Agent OS）

1. **五大并行演化的“求职 Agent / 任务”UI 子系统在扁平 `components/` 目录内严重重叠与割裂**：
   - **子系统 A — `CareerStudioWorkspace`（9 Tab 工程证据与信任套件，含 12 个子文件）**：拥有独立的 `/context`、`/committee/*`、`/harvest/*`、`/replay/*`、`/privacy/*`、`/mcp-client/*`、`/twin/*` 协议体系，但全部 12 个子面板**几乎 100% 硬编码中文**且呈高密度压缩排版，仅外层壳体有部分 `t()`。
   - **子系统 B — `CareerCoachWorkspace`（6 模式成长教练，含 `CareerDrills` / `CareerPractice` / `CareerTrainingPanel` / `StudioExercise` / `StudioWritingReview`）**：嵌于 `AgentWorkspace` 与 `GrowthWorkspace`，维护第 2 套简历提案审批流（`CareerCoachWorkspace.tsx:346-376`）。
   - **子系统 C — `CareerTaskPanel` + `UnifiedCareerTaskSurface` + `WritingPlanReview`**：同时挂载在 `AgentWorkspace` 与全局 `AgentSidebar`（`App.tsx`），维护第 3 套简历改写审阅与长期事实晋级流；其 `useSelectedRuntime`（`CareerTaskPanel.tsx:113-135`）甚至与 `AgentWorkspace` / `AutopilotStudioWorkspace` 存在**运行时支持分裂**（拒绝 ChatGPT 套餐，并完全忽略 Antigravity ACP 与 Native 多账号 CLI）。
   - **子系统 D — `CareerCapabilityTask` + `EvidenceItemHandoff`**：直接硬编码嵌在通用组件 `BetterMeAgentCenter.tsx:91`，维护第 4 套 Ollama 工具生成 + 证据核对 + 简历采纳流程，与 `SandboxCodingLab` / `CareerTaskPanel` 彻底割裂。
   - **子系统 E — `CareerInventory` + `InventoryVoice` + `InventoryJobCheck` + `RequirementEvidencePanel`**：独立 `<dialog>` 盘点流与第 2 套语音输入实现（`InventoryVoice` 仅限本机普通话，与 Batch 2 的 `AgentVoiceInput` 并行重复）。
   - **结果**：仅“AI 提案写回简历”就在全应用分散了 **5 套互相不复用的审批 UI**（`AgentWorkspace`、`AgentCompanion`、`CareerAnalysisPanel`、`CareerCoachWorkspace`、`CareerTaskPanel` + `CareerCapabilityTask`）。
2. **高价值的通用 Agent OS 内核能力被深埋在 `Career*` 目录下**：
   - `CareerTrustPanel.mcp.tsx`（已审 MCP 服务器清单预览、JSON Schema 表单化参数校验、逐次调用授权与不可信输出隔离）本质是 **Agent OS 级 MCP Client 控制台**。
   - `CareerTrustPanel.privacy.tsx` + `CareerPrivacyLocalPanel.tsx`（本机隐私防火墙 -> 逐字段核对 -> 受控云端单次披露）本质是 **Agent OS 级 Privacy Gateway**。
   - `CareerReplayFeedbackPanel.tsx` 的 `01 / 执行时间线`（确定性检查点回放、断点分叉与防副作用重放）本质是 **Agent OS 级 Time-Travel Replay 调试器**。
   - `CareerArchitectureLab.tsx` 本质是 **通用架构白板与故障传播推演器**。
   - 以上 4 项若剥离求职业务耦合并提升至 OS 核心层（`features/mcp/`、`features/privacy-gateway/`、`features/replay/`、`features/whiteboard/`），将成为开源通用桌面 Agent OS 的核心护城河。
3. **本批次发现的关键逻辑 / 状态 / 安全 / 性能 Bug**：
   - **P0 同意/安全边界缺陷（`CareerPractice.tsx:42-47`）**：导入外部 `.json` 练习代码包后**未重置 `consent` 复选框**，用户此前勾选的运行授权会静默延续到新导入的不可信代码上。
   - **P0 静默运行时兼容断裂（`CareerTaskPanel.tsx:113-135`）**：`useSelectedRuntime` 仅识别 4 个手动 CLI ID 并显式拒绝 ChatGPT，对 `antigravity` 和 `native` 多账号选择完全漏判（回落到 `llmConfig` API Key 报错），导致配置了 Antigravity/Native CLI 的用户无法启动职业任务。
   - **P1 重复挂载与跨工作区状态污染（`UnifiedCareerTaskSurface.tsx:21-33,50`）**：`activated` 置 `true` 后永不回收，与 `AgentWorkspace` 内嵌的 `CareerTaskPanel` 同时存活、双倍轮询且竞争同一 `localStorage` 键；切换 `workspaceKey` 时旧工作区的 `pinnedJob` 会泄漏至新工作区；每次渲染同步读 `localStorage`。
   - **P1 模态框闪烁与取消请求（`CareerInventory.tsx:46-48`）**：`useEffect([load])` 依赖 `source` 对象引用，父组件重渲染传入新对象时会触发 `dialog.close()` -> `abort()` -> `dialog.showModal()` 重开并中断进行中的语音/追问。
   - **P1 `<KeepAliveSlot>` 切换销毁全部子状态（`CareerStudioWorkspace.tsx:243-245`）**：`active === false` 早退直接卸载 9 个 Tab 中未保存的白板、MCP 连接、排版候选与复盘草稿。
   - **P1 同步 `URL.revokeObjectURL` 下载竞态（`CareerCoachWorkspace.tsx:437`, `CareerStudioWorkspace.tsx:274`, `CareerArchitectureLab.tsx:395`, `CareerLayoutPanel.tsx:212`）**：同步或 0ms 吊销 Blob URL，在 Safari/WebKit/Electron 下高概率导致导出文件损坏或下载失败。
   - **P1 子组件意外卸载丢草稿（`CareerTrainingPanel.tsx:163`）**：`{career && !saving && !disabled && <TrainingKitPanel ... />}` 在父级 `CareerCoachWorkspace` 任一 `busy` 或保存报错期间卸载整个 `TrainingKitPanel`。
   - **P1 隐式跨文件 CSS 依赖（`RequirementEvidencePanel.tsx`）**：依赖 `requirement-evidence.css`（1,044 行），但该样式仅经 `advisor-compact.css:1` -> `AgentTaskNavigation.tsx` 间接加载；在 `JdMatchModal` 独立打开时若未进入过顾问页则样式全失。
   - **P1 后台高频无保护轮询（`CareerCapabilityTask.tsx:18,27`）**：展开后每 1.8s 无条件全量拉取（即使全任务已终态且无防重入），且 `createCapabilityClient()` 冻结了首次挂载租约，切换账号后永久报错。

---

### 2. Batch 4 File-by-File Ledger（#63–#93）

#### #63 `apps/web/src/components/CareerAnalysisPanel.tsx`
- **行数**：180 行（高密度压缩排版，约 28KB）
- **职责**：`CareerStudioWorkspace` 内 4 个差异巨大的分析工作流合体面板——影子招聘委员会（`committee`）、反事实路径推演（`simulation`）、岗位情报取证（`forensics`）、Vork 参数徽章与技能星图（`spatial`）。
- **使用状态**：`ACTIVE`（由 `CareerStudioWorkspace.tsx:10` 渲染；2 个测试覆盖）。
- **目录重构建议**：虽然行数压缩在 180 行，但承载 4 套独立状态机（29 个 `useState`），应按领域拆为 4 个独立可读组件放入 `features/career/studio/panels/`：`CommitteePanel.tsx`、`SimulationPanel.tsx`、`ForensicsPanel.tsx`、`SpatialBadgePanel.tsx`。
- **缺陷与精确行号**：
  - `L72`：`startCommittee` 行号校验遗漏 `Number(firstLine) < 1` 检查（对比 `L84` `startBadge` 有 `startLine < 1`），允许提交 `0` 或负行号。
  - `L121`：`setAdoptAttempted` 在 `await props.onApplyWording(...)` **之前**加入 `claimId`；若写回因网络/冲突失败，按钮将永久禁用且无核对恢复路径。
  - `L131`：`Number(hours)` 与 `Number(days)` 未校验 `Number.isFinite` 及正数，输入非数字会向 `/simulation/start` 发送 `NaN`（JSON 序列化为 `null`）。
  - `L141`：未校验 URL 协议即渲染 `<a href={ref.url} target="_blank" rel="noreferrer">`（`javascript:` XSS 风险）。
  - `L50, L113`：`pendingCommittee` 存于 `useRef` 而非 `useState`，依赖外部 `setBusy` 碰巧触发重渲染才更新提示。
  - `L1-180`：100% 硬编码中文（无 `useUiPreferences` / `t()`）。

#### #64 `apps/web/src/components/CareerArchitectureLab.tsx`
- **行数**：469 行（约 59KB 高密度单行排版）
- **职责**：SVG 交互式架构白板（节点/连线/标注拖拽、键盘操作、撤销重做、离线故障传播注入、授权源码引用、AI 证据面试官与快照导出）。
- **使用状态**：`ACTIVE`（由 `CareerStudioWorkspace.tsx:13` 渲染；1 个测试覆盖）。
- **目录重构建议**：剥离求职文案与 `Career*` 前缀，拆分为通用 `features/whiteboard/ArchitectureWhiteboard.tsx`（画布、历史栈、导出）与 `features/career/studio/ArchitectureInterviewDock.tsx`（故障面试官）。
- **缺陷与精确行号**：
  - `L451-452`：节点标题、说明、连线文本的每次 `onChange` 击键都调用 `mutate(..., true)`（L148），将 50 步撤销历史栈在打一句短语时瞬间塞满，同时 `update(next, true)`（L138）会清空草稿回答与导出预览。
  - `L463`：架构答复 `<textarea>` 每次击键都触发 `update({ ...revision + 1 })`，反复全量重算 `architectureGraphFingerprint` / `architectureDocumentFingerprint`（L91-92）和全量 Bezier 边路径。
  - `L405-409`：冗余的死回退函数 `edgePath(edge)`（逻辑与 `L96-105` `edgePathById` 完全重复）；且 `L429, L447, L452, L459` 线性扫描 `document.nodes.find(...)` 而未利用已建好的 `nodeById` Map（L93）。
  - `L101, L250, L407, L451`：多处硬编码尺寸常量 `180`/`84`/`42`/`1020`/`676`，未统一引用 `ARCHITECTURE_CANVAS`。
  - `L395`：`setTimeout(() => URL.revokeObjectURL(url), 0)` 过早吊销 Blob URL，在 Safari/WebKit 易触发下载失败。
  - `L113-114`：渲染体内直接调用 `props.getCurrentBinding()`；100% 硬编码中文。

#### #65 `apps/web/src/components/CareerCapabilityTask.tsx`
- **行数**：95 行（高密度排版）
- **职责**：嵌于 `BetterMeAgentCenter` 的求职能力任务面板（岗位要求变化对比 / 项目证据核对、Ollama 动态生成工具、版本停用与复验、报告保存回执）。
- **使用状态**：`ACTIVE / LEGACY_DUPLICATE`（仅被 `BetterMeAgentCenter.tsx:91` 挂载，但与 `SandboxCodingLab`、`CareerTaskPanel`、`CareerStudioWorkspace` 严重功能重叠）。
- **目录重构建议**：从通用 `BetterMeAgentCenter` 中彻底解耦；将其核心“动态生成受审工具并复用”能力与 `SandboxCodingLab` 合并为通用能力插件，或归拢到 `features/career/`。
- **缺陷与精确行号**：
  - `L27`：面板展开后无条件每 1.8s 轮询 `client.load()`，即使无运行中任务也不暂停、不防重入、不监听 `document.hidden`。
  - `L18, L24, L32`：`useMemo(() => createCapabilityClient(), [])` 永久捕获挂载时刻的身份租约；若用户在 `BetterMeAgentCenter` 存活期间切换账号，每次操作和 1.8s 轮询都将持续触发 `client.assert()` 异常。
  - `L64`：硬编码模型提示 `"gemma4:e2b-it-qat · 本地权重 · 每任务限时 9 分钟"`，与用户实际模型脱节。
  - `L1-95`：100% 硬编码中文。

#### #66 `apps/web/src/components/CareerCoachWorkspace.tsx`
- **行数**：634 行（约 75.7KB）
- **职责**：6 模式职业成长教练工作区（规划分析 `analysis`、修改建议 `resume`、学习方案 `plan`、学习监督 `review`、针对性刷题 `drill`、模拟面试 `interview`），含本地草稿恢复、跨窗口冲突告警、模型调用编排与简历提案写回。
- **使用状态**：`ACTIVE`（由 `AgentWorkspace.tsx` 挂载；5 个测试引用）。
- **目录重构与拆分方案（>=600 行强制拆分）**：
  - 迁入 `apps/web/src/features/career/coach/` 并拆分：
    1. `CareerCoachWorkspace.tsx`（~130 行）：布局壳与模式路由。
    2. `useCoachSession.ts`（~160 行）：`run`、`invalidate`、权限指纹与恢复状态机。
    3. `CoachSetupRail.tsx`（~90 行）：侧栏目标、资料授权与模型记忆控制。
    4. `modes/` 拆分：`CoachAnalysisMode.tsx`、`CoachResumeMode.tsx`、`CoachPlanMode.tsx`、`CoachReviewMode.tsx`、`CoachInterviewMode.tsx`。
    5. 抽离共享 `hooks/useSpotlightPointer.ts`（合并与 `CareerStudioWorkspace.tsx:41-75` 的完全重复代码）。
- **缺陷与精确行号**：
  - `L35-36`：`import` 语句错位写在顶层可执行常量（L31-33）之后。
  - `L67-101`：与 `CareerStudioWorkspace.tsx:41-75` 逐字复制粘贴 Spotlight rAF 动画引擎。
  - `L202`（**后台孤儿任务泄漏**）：组件卸载清理调用了 `controller.abort()` 和 `agent.stop()`，却漏掉了 `invalidate()`（L194）中的 `taskClient.pause(hostTask.current.id)`，导致服务端 `CoachGuidanceTask` 持续空转耗尽预算。
  - `L388`（**异步陈旧闭包**）：`adopt()` 在 `await agent.context(...)`（L383）之后，L386 正确改读 `stateRef.current`，但 L388 仍读取陈旧闭包 `state.activePlan`。
  - `L437`（**下载竞态**）：`link.click()` 后同步执行 `URL.revokeObjectURL(url)`，在 Safari/Electron 下易导致备份 JSON 下载失败。
  - `L449`：`localizedModes.find(...)!` 非空断言无兜底。
  - `L555`：单行 JSX 内将 `planChanges(state.activePlan.plan, candidate)` 重复执行 **4 次**。
  - `L558`：直接将 `JSON.stringify(record.payload)` 原始 JSON 渲染给终端用户。
  - `L595`：`onSource` 内使用非空断言 `state.activePlan!.id`。
  - `L475-606`：严重半汉化（仅顶部栏与按钮调用 `t()`，其余 90% 正文硬编码中文）。

#### #67 `apps/web/src/components/CareerDrills.tsx`
- **行数**：64 行
- **职责**：`CareerCoachWorkspace` 的“针对性刷题”模式子组件（按主题出题、保存作答、模型评价、质疑评价与间隔复习安排）。
- **使用状态**：`ACTIVE`（由 `CareerCoachWorkspace.tsx:12` 导入）。
- **目录重构建议**：移至 `apps/web/src/features/career/coach/modes/CareerDrills.tsx`。
- **缺陷与精确行号**：
  - `L38`：作答 `<textarea>` 每次击键调用 `mutate(...)` 写入整个 `CoachState`（触发持久层频繁脏写，应用本地 state + debounce）。
  - `L37`：`criteria.map(item => <li key={item}>)` 在模型返回重复评估标准时产生重复 React key。
  - `L59`：渲染体内直接调用 `Date.now()` 判断“（已到期）”，无刷新机制且破坏纯渲染。
  - `L1-64`：100% 硬编码中文。

#### #68 `apps/web/src/components/CareerEvidenceInbox.tsx`
- **行数**：36 行（极端单行压缩，每行 ~1,000 字符）
- **职责**：`CareerStudioWorkspace` 的“日常高光捕手”Tab（本地 Git 仓库限时订阅、拉取新提交微卡片、人工贡献边界审阅与长期本人陈述提案）。
- **使用状态**：`ACTIVE`（由 `CareerStudioWorkspace.tsx:11` 导入）。
- **目录重构建议**：移至 `features/career/studio/panels/CareerEvidenceInbox.tsx` 并格式化展开为标准多行 TSX；其中的“只读 Git 仓库基线增量观察”模式可提炼为通用 Agent OS Git Harvester。
- **缺陷与精确行号**：
  - `L19`：`run()` 无组件卸载保护（unmount 后仍调用 `setSnapshot`/`setBusy`/`setError`）。
  - `L24`：`preview.expiresAt <= Date.now()` 仅渲染时检查一次，预览过期后按钮保持可点直至下次重渲染。
  - `L32`：`setAttempted` 在 `await onAdoptEvidence(...)` 之前锁死，失败后用户无法重试或对账。
  - `L1-36`：100% 硬编码中文且可读性极差。

#### #69 `apps/web/src/components/CareerInventory.tsx`
- **行数**：181 行
- **职责**：原生 `<dialog>` 模态向导式履历盘点工作台（4 阶段访谈、本机普通话语音输入、模型单次追问、全景共识卡审阅、选材策略与私有工作画像撤回）。
- **使用状态**：`ACTIVE`（由 `GlobalWorkspaceOverlays.tsx` 挂载）。
- **目录重构建议**：移至 `apps/web/src/features/career/inventory/CareerInventoryModal.tsx`，并按阶段拆分为 `InterviewStepView` / `ReviewStepView` / `StrategyReceiptView`。
- **缺陷与精确行号**：
  - `L46-48`（**P1 弹窗闪烁与中断**）：`useEffect(..., [load])` 依赖 `load` -> 依赖 `source` 对象引用；父组件重渲染生成新 `source` 对象时会立即执行 `dialog.close()` + `abort()` + 重新 `showModal()` 并重新拉取，直接打断用户正在进行的语音录入或模型追问！
  - `L178`（**并发竞态**）：“撤回这项偏好”内联 async IIFE 未获取 `lock.current` 互斥锁，可与 `act()` / `op()` 并发冲突，且直接 `setError(String(err))` 暴露原始错误文本。
  - `L125-177`：十余个 `<button>` 均遗漏 `type="button"`。
  - `L135`：单行 JSX 内重复执行 `source.groups.find(g => g.kind === "work")` 三次。
  - `L1-181`：100% 硬编码中文与普通话假设。

#### #70 `apps/web/src/components/CareerJobObservationEditor.tsx`
- **行数**：38 行
- **职责**：`CareerStudioWorkspace` 选岗步骤中用于补录岗位分组编号、逐项技能硬门槛/权重、可比年度基本薪资与实际刷新观察时间的折叠编辑器与 Zod 校验器。
- **使用状态**：`ACTIVE`（由 `CareerStudioWorkspace.tsx:12` 导入；1 个测试覆盖）。
- **目录重构建议**：移至 `features/career/studio/CareerJobObservationEditor.tsx`。
- **缺陷与精确行号**：
  - `L14`：时间戳正则 `/\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/` 缺少开头锚点 `^`。
  - `L28`：`changeRequirement` 先过滤再追加，每次编辑都会改变该技能在 `value.requirements` 中的排序位置。
  - `L33`：清空权重输入框时 `Number("")` 变为 `0`（低于 `min="1"`），直到提交创建上下文时才抛 Zod 报错。
  - `L1-38`：100% 硬编码中文。

#### #71 `apps/web/src/components/CareerLayoutPanel.tsx`
- **行数**：260 行（约 34KB 高密度排版）
- **职责**：简历排版核对与有界自愈面板（隐藏 DOM 真实渲染测量、最多 3 轮/9 候选迭代、逐条差异勾选复测、只读纸张预览，以及真实 PDF/DOCX 最终导出文件 SHA-256 与字符/链接完整性独立检验）。
- **使用状态**：`ACTIVE`（由 `CareerStudioWorkspace.tsx:14` 渲染；`services/career-final-export.tsx` type-import；1 个测试覆盖）。
- **目录重构建议**：移至 `features/career/layout/CareerLayoutPanel.tsx`，并将“隐藏 DOM 测量 + 最终产物完整性诊断”拆为两个独立子组件（`LayoutProposalRunner.tsx`、`FinalArtifactInspector.tsx`）。
- **缺陷与精确行号**：
  - `L63, L189, L198, L199`：4 处使用同步 `JSON.parse(JSON.stringify(...))` 深拷贝简历对象（现代浏览器/Electron 应统一用 `structuredClone`）。
  - `L176`：`adopted.current = true; setAdoptionAttempted(true)` 在 `adoptCareerLayoutSelection` 之前落锁，若发生瞬时错误将永久禁止在当前会话重试。
  - `L212`：`setTimeout(() => URL.revokeObjectURL(url), 0)` 存在 0ms 吊销下载竞态。
  - `L1-260`：100% 硬编码中文。

#### #72 `apps/web/src/components/CareerPractice.tsx`
- **行数**：59 行
- **职责**：`CareerCoachWorkspace` 学习监督模式内嵌的浏览器隔离 JS 代码练习小部件（当前写死唯一练习 `TRANSITION_EXERCISE`）。
- **使用状态**：`ACTIVE`（由 `CareerCoachWorkspace.tsx:10` 导入）。
- **目录重构建议**：移至 `features/career/coach/CareerPractice.tsx`，或并入 `TrainingKitPanel` / `SandboxCodingLab` 统一代码沙箱体系。
- **缺陷与精确行号**：
  - `L42-47`（**P0 授权边界漏洞**）：用户导入外部 `.json` 练习文件更新代码后，**未调用 `setConsent(false)`**！此前勾选的执行授权会静默覆盖新导入的不可信代码。
  - `L3, L37-40`：写死单一固定题目 `TRANSITION_EXERCISE` 与 `resources[0]`，无法适配学习方案中的多样化任务。
  - `L1-59`：100% 硬编码中文。

#### #73 `apps/web/src/components/CareerPrivacyLocalPanel.tsx`
- **行数**：71 行
- **职责**：私有源码仅留本机范围配置与锁定本地 Embedding 模型的单次向量检索控制台。
- **使用状态**：`ACTIVE`（由 `CareerTrustPanel.privacy.tsx:6` 导入；1 个测试覆盖）。
- **目录重构建议**：属于**通用 Agent OS 本地隐私与本地向量检索网关**，应剥离 `Career` 命名迁至 `features/privacy-gateway/LocalPrivacyScopePanel.tsx`。
- **缺陷与精确行号**：
  - `L19, L47-50, L53`：`cancel()` 先调用 `action.cancel()` 写入 `action.error`，再通过 `control.run(...)` 成功取消并清空 `operationId`；一旦 `operationId` 清空，L53 重新渲染 `<TrustActivity action={action} />`，导致用户**成功取消后立刻弹出过期的错误警告横幅**。
  - `L1-71`：100% 硬编码中文、压缩排版。

#### #74 `apps/web/src/components/CareerReplayFeedbackPanel.tsx`
- **行数**：315 行（高密度排版）
- **职责**：三大模块合体：01 执行检查点时间线与断点分叉（`/replay/*`）、02 投递结果与面试转写/录音 SHA 复盘（`/feedback/*` + 内嵌 `InterviewFollowUpPanel`）、03 个人运行时规则侧写补丁审批/回退/导出（`/rules/*`）。
- **使用状态**：`ACTIVE`（由 `CareerStudioWorkspace.tsx:16` 导入；1 个测试覆盖）。
- **目录重构建议**：拆分为 3 个清晰模块，并将“执行检查点回放/分叉”与“个人规则侧写演进”提升为通用 Agent OS 能力（`features/replay/ExecutionReplayTimeline.tsx`、`features/rules/PersonalRuleSidecarPanel.tsx`），求职投递/面试反馈留驻 `features/career/feedback/`。
- **缺陷与精确行号**：
  - `L73, L149, L282`（**时区 UX Bug**）：用 `<input type="datetime-local">`（浏览器本地时间控件）承载 UTC 字符串并拼 `${eventDate}Z`，迫使中文用户手动换算 UTC 偏移。
  - `L22, L103`：`loadRun` 对最多 4,000 个 checkpoint 用 `Promise.all(map(validateReplayCheckpoint))` 在主线程并发做 SHA-256 校验，大分支会阻塞 UI 渲染帧。
  - `L158, L168`：`importText` / `importAudio` 在 `await` 之后才重置 `event.target.value = ""`（建议提前捕获元素引用并置空）。
  - `L173-199`：`saveFeedback` 成功后未清空 `pendingFeedback.current`（仅靠用户改输入触发 `feedbackChanged` 清理）。
  - `L1-315`：100% 硬编码中文。

#### #75 `apps/web/src/components/CareerStudioWorkspace.tsx`
- **行数**：280 行（高密度排版，约 28KB）
- **职责**：9-Tab“演练与证据”总工作区壳（3 步只读快照授权向导 -> 锁定的 9 个工程与信任 Tab + 后台运行任务轮询 + 排版/证据正式采纳门禁）。
- **使用状态**：`ACTIVE`（由 `apps/web/src/app-shell/workspace-preload.ts` 懒加载；2 个测试覆盖）。
- **目录重构建议**：迁入 `apps/web/src/features/career/studio/CareerStudioWorkspace.tsx`，将步骤 1–3 向导抽为 `StudioScopeSetupWizard.tsx`，并从 `App.tsx:32` 移除对其样式的全局急加载（保留组件内部导入即可）。
- **缺陷与精确行号**：
  - `L243-245`（**P1 切页丢失状态**）：`props.active === false` 时早退返回空 `<div hidden>`，每次切走 Tab 都会卸载整个 9 Tab 子树（丢失白板未保存画图、已连上的 MCP 会话、已编译排版候选、复盘事件草稿），彻底破坏 `<KeepAliveSlot>`。
  - `L88-97`：在 React 渲染函数体内直接修改 `layoutSource.current` / `architectureEvidence.current` 并同步执行 `JSON.parse(JSON.stringify(props.resume))`（违背 React 18 并发渲染纯度要求）。
  - `L131-140`：轮询 `useEffect` 依赖 `operations`，每次读回更新 `operations` 都会注销并重建定时器，使实际轮询间隔退化为每次 1200ms 而非 1500ms。
  - `L274`：架构图导出回调在 `anchor.click()` 后同步 `URL.revokeObjectURL(url)`（下载竞态）。
  - `L41-75`：与 `CareerCoachWorkspace.tsx:67-101` 重复实现 Spotlight rAF 逻辑。
  - `L147, L269`：每次渲染创建新 `spatialBinding` 对象与 `getSpatialBinding` 闭包，破坏子组件 memo。
  - `L268-276`：外层壳体支持 `t()`，但 9 个子 Tab 全部硬编码中文，英文模式下出现严重双语割裂。

#### #76 `apps/web/src/components/CareerTaskPanel.tsx`
- **行数**：777 行（~93KB 高密度单行巨无霸组件）
- **职责**：Host 驱动的有界职业任务全生命周期面板（任务约定、岗位快照/手动粘贴、分组简历字段选择、项目资料/只读目录/远程 Git 授权、共享根预算与沙箱工具、运行中轮询、`WritingPlanReview`、语义核查逐条确认、保存回执对账、工具安装/撤销、长期事实提案）。
- **使用状态**：`ACTIVE`（被 `AgentWorkspace.tsx` 与 `UnifiedCareerTaskSurface.tsx` 同时挂载；3 个测试覆盖）。
- **目录重构与拆分方案（>=600 行强制拆分）**：
  - 迁至 `apps/web/src/features/career/task-panel/`，并将通用 Host 有界任务引擎抽离为 `features/agent-tasks/useBoundedTaskSession.ts`：
    1. `CareerTaskPanel.tsx`（~130 行）：外层容器 + 身份订阅重挂载。
    2. `useCareerTaskSession.ts`（~220 行）：列表/轮询/幂等提交/保存对账/事实提交状态机。
    3. `CareerTaskSetupWizard.tsx`（~210 行）：Step 1–3 与底部就绪条 Dock。
    4. `CareerTaskActiveReview.tsx`（~180 行）：执行状态、追问/`WritingPlanReview`、草稿 Diff 与语义核查确认。
    5. `CareerTaskToolsAndFacts.tsx`（~120 行）：任务构建工具安装/撤销与长期本人陈述确认。
    6. `useSelectedRuntime`（L113-135）：废除重复实现，统一接入 `useAgentTaskRuntime`。
- **缺陷与精确行号**：
  - `L113-135`（**P0 运行时兼容断裂**）：自建的 `useSelectedRuntime` 仅认 4 个手动 CLI ID、硬拒绝 `chatgpt`，且**完全漏掉 `antigravity` 和 `native` 多账号选择**，导致用户在系统设置中配好 Antigravity/Native CLI 后在此面板仍被报“没有明确选择可用的模型”。
  - `L137`：`key={JSON.stringify([currentPrincipal()?.id, props.workspaceKey])}` 未订阅身份变更事件，账号切换若未触发父组件重渲染则不会重挂载 `TaskSession`。
  - `L158-162`：`savedJobs` 仅在 `activeJob` 变化时调用 `peekOpportunityLibrary()`，未监听 `betterme:opportunities-updated`，新收藏的岗位不会出现在下拉列表中。
  - `L190-191`：在渲染体中直接写 `credentials.current`。
  - `L238-239, L257, L265`：将 `t` 放入 `useEffect` 依赖数组，切换中英文会无故重新请求任务列表、工具库并重启轮询。
  - `L708-709`：在 `t(zh, en)` 两个参数中重复执行 `.filter()` 与 `.find()`。

#### #77 `apps/web/src/components/CareerTrainingPanel.tsx`
- **行数**：175 行
- **职责**：连接学习计划任务、岗位原句要求与 `TrainingKitPanel` 训练工坊的桥接面板（支持切回历史计划版本、歧义原句行号消歧、能力目标绑定）。
- **使用状态**：`ACTIVE`（由 `CareerCoachWorkspace.tsx:13` 渲染；`App.tsx` 与 `AgentWorkspace.tsx` type-import `TrainingRequirementSelection`）。
- **目录重构建议**：移至 `apps/web/src/features/career/coach/CareerTrainingPanel.tsx`。
- **缺陷与精确行号**：
  - `L163`（**P1 意外卸载丢草稿**）：`{career && !saving && !disabled && <TrainingKitPanel ... />}` 当外层 `CareerCoachWorkspace` 处于任何 `busy` 状态或出现持久化冲突时，会直接卸载整个 `TrainingKitPanel`，销毁用户正在编写的训练作答！应向 `TrainingKitPanel` 透传 `disabled` 属性而非条件卸载。
  - `L35, L98`：父组件 `CareerTrainingPanel` 与子组件 `TaskTraining` 均在每次渲染无 `useMemo` 地重复解析 `careerTrainingRequirements(job)`。

#### #78 `apps/web/src/components/CareerTrustDiagramPublication.tsx`
- **行数**：85 行
- **职责**：从已保存的架构白板筛选特定节点、连线与字段，经脱敏预览后冻结为公开图示候选记录（供数字胶囊选用）。
- **使用状态**：`ACTIVE`（由 `CareerTrustPanel.publication.tsx:7` 渲染）。
- **目录重构建议**：移至 `features/career/trust/CareerTrustDiagramPublication.tsx`。
- **缺陷与精确行号**：
  - `L46, L80`：`setAttempted(true)` 在 `confirm()` 请求前锁定，若冻结失败用户必须改动输入才能解锁。
  - `L71`：`privateTerms` 含单字符行时静默禁用预览按钮，未向用户展示任何校验提示。
  - `L60, L76`：使用数组下标 `index` 作为 React `key`；100% 硬编码中文。

#### #79 `apps/web/src/components/CareerTrustPanel.contracts.ts`
- **行数**：42 行
- **职责**：集中定义数字胶囊公开（`Capsule` / `Capability`）、隐私披露防火墙（`PrivacyContext` / `Disclosure`）与 MCP 双向客户端（`McpManifest` / `Tool` / `CallPreview`）的 Zod Schema 契约。
- **使用状态**：`ACTIVE`（被 `CareerTrustPanel*` 与 `CareerPrivacyLocalPanel` 共 6 个文件共享）。
- **目录重构建议**：拆为三份独立契约并按架构层级归位：MCP 契约与隐私网关契约迁入 `@better-me/agent-contracts`（通用 Agent OS 协议），数字胶囊契约留驻 `features/career/trust/publication.contracts.ts`。
- **缺陷与精确行号**：
  - `L1-42`：将 3 个正交子域的 24 个 Zod schema 压缩耦合在同一文件，且把通用 MCP/Privacy 协议归类于 `CareerTrustPanel.*`。
  - `L13`：安全亮点——显式限定 `capabilityUrl`/`mcpEndpoint` 仅允许 `https:` 或回环 `http:`。

#### #80 `apps/web/src/components/CareerTrustPanel.mcp.tsx`
- **行数**：52 行
- **职责**：Host 已审查 MCP 服务器浏览、工具/资源子集裁剪、权限清单预览连接、基于 JSON Schema 自动渲染参数表单及逐次审批调用与不可信输出展示。
- **使用状态**：`ACTIVE`（由 `CareerTrustPanel.tsx:5` 渲染）。
- **目录重构建议**：**极高价值的通用 Agent OS 能力**，必须剥离 `Career` 外壳提升为 OS 级 `features/mcp/McpClientConsole.tsx`（接入顶层工具/系统设置工作区），展开压缩排版并补充 `t()` 国际化。
- **缺陷与精确行号**：
  - `L14`：无 `enum` 的可选 `boolean` 字段未触碰也会被强行填入 `args[name] = false`，可能改变 MCP 工具默认行为。
  - `L35`：`setAttempted(true)` 在请求返回前锁定，失败后无法直接重试。
  - `L38`：使用全局硬编码 `id="ctr-mcp-title"` 而非 `useId()`；100% 硬编码中文。

#### #81 `apps/web/src/components/CareerTrustPanel.privacy.tsx`
- **行数**：30 行
- **职责**：本地隐私防火墙 -> 逐字段核对披露草稿 -> 单独确认单次发送云端模型 -> 持久状态查询与一键撤权控制台。
- **使用状态**：`ACTIVE`（由 `CareerTrustPanel.tsx:6` 渲染；1 个测试覆盖）。
- **目录重构建议**：**通用 Agent OS 隐私网关核心组件**，应提升至 `features/privacy-gateway/PrivacyDisclosureConsole.tsx` 并展开格式化、补齐国际化。
- **缺陷与精确行号**：
  - `L9-10`：`runtime` 参数宽泛声明为 `unknown`，每次渲染重新执行 `TrustRuntime.safeParse(runtime)`。
  - `L28`：链式非空断言 `(result?.result ?? readback!.operation.result)!` 脆弱易碎；硬编码 `id="ctr-privacy-title"`（L19）与 100% 中文。

#### #82 `apps/web/src/components/CareerTrustPanel.publication.tsx`
- **行数**：53 行
- **职责**：只读数字胶囊（选择已审公开事实、字段裁剪、脱敏预览、发布快照、签发 1 小时限时访问链接 / 只读 MCP 令牌、本机生成 SVG 二维码与线上撤销）。
- **使用状态**：`ACTIVE`（由 `CareerTrustPanel.tsx:4` 渲染）。
- **目录重构建议**：移至 `features/career/trust/CareerTrustPublication.tsx`，并懒加载 `qrcode`（L2 当前在 `CareerTrustPanel` 挂载时即急加载）。
- **缺陷与精确行号**：
  - `L29, L48`：`Date.parse(current.expiresAt) <= Date.now()` 仅在渲染时求值，到期后未自动禁用“签发”按钮。
  - `L43`：`privateTerms` 含单字符项静默禁用按钮且无错误提示。
  - `L49`：复制敏感 MCP Bearer Token 后未提供自动清理剪贴板或隐藏提示；100% 硬编码中文与硬编码 `id="ctr-publication-title"`（L37）。

#### #83 `apps/web/src/components/CareerTrustPanel.shared.tsx`
- **行数**：19 行
- **职责**：`CareerTrustPanel*` 共用的异步请求 Hook `useTrustAction`、活动状态提示 `TrustActivity`、哈希折叠卡 `TrustHashDetail` 及时间/集合小工具。
- **使用状态**：`ACTIVE`（被 5 个信任面板文件共享）。
- **目录重构建议**：提升为通用 `hooks/useAbortableSchemaAction.ts`（修复错误吞没问题）。
- **缺陷与精确行号**：
  - `L11`（**排障黑洞**）：`catch` 完全忽略异常对象，无论是网络断开、HTTP 403 还是 Zod Schema 校验失败均显示同一句笼统提示，无法定位根因。
  - `L14`：`cancel()` 将取消提示写入 `error` 通道，在 `CareerPrivacyLocalPanel.tsx:48,53` 引发误报红字警告。

#### #84 `apps/web/src/components/CareerTrustPanel.tsx`
- **行数**：15 行
- **职责**：整合“数字胶囊 / MCP 连接 / 隐私流水线”的 3-Tab 控制台容器。
- **使用状态**：`ACTIVE`（由 `CareerStudioWorkspace.tsx:15` 渲染；1 个测试覆盖）。
- **目录重构建议**：将 MCP 连接与隐私流水线拆回通用 Agent OS 系统层，此处仅保留求职“数字胶囊”独立 Tab。
- **缺陷与精确行号**：
  - `L9`：声明了未使用的死 prop `contextRevision?: number`。
  - `L14`：使用全局硬编码 DOM ID（`ctr-${id}-tab` / `ctr-${id}-panel`）+ `document.getElementById`，且 3 个重面板全量预挂载（导致仅用 MCP 也预加载 `qrcode`）。

#### #85 `apps/web/src/components/EvidenceItemHandoff.tsx`
- **行数**：68 行
- **职责**：`CareerCapabilityTask` 内单条证据要求的本人贡献审阅、修订历史展示、待审核提案生成与撤权组件。
- **使用状态**：`ACTIVE`（仅由 `CareerCapabilityTask.tsx:4` 导入）。
- **目录重构建议**：随 `CareerCapabilityTask` 归并入 `features/career/evidence/`，并展开可读格式。
- **缺陷与精确行号**：
  - `L14, L40`：若 `<details>` 展开期间外部更新了 `latest`，组件本地 `decision` 停留在初始快照，触发 `stale` 后必须手动点击“载入最新核对”。
  - `L1-68`：100% 硬编码中文。

#### #86 `apps/web/src/components/InventoryJobCheck.tsx`
- **行数**：18 行
- **职责**：在 JD 匹配抽屉/弹窗中折叠展示“用我的私有偏好核对岗位”（纯本地对比 `InventoryProfile` 与 JD 原文）。
- **使用状态**：`ACTIVE`（由 `JdMatchDrawer.tsx` 与 `JdMatchModal.tsx` 导入）。
- **目录重构建议**：迁至 `features/career/inventory/InventoryJobCheck.tsx`，并显式导入所需样式而非依赖 `App.tsx:23` 全局注入 `career-inventory.css`。
- **缺陷与精确行号**：
  - `L11-12`（**焦点闪烁 Bug**）：展开后监听全局 `window` `focus` 事件并在每次切回窗口时立即 `setProfile(null)` 重拉画像，导致界面不断闪烁“读取本人已确认的偏好…”。
  - `L1-18`：100% 硬编码中文。

#### #87 `apps/web/src/components/InventoryVoice.tsx`
- **行数**：49 行
- **职责**：`CareerInventory` 专属的按住说话（Push-to-Talk）本机普通话听写组件，支持转写核对与不确定词定位跳转。
- **使用状态**：`ACTIVE / LEGACY_DUPLICATE`（仅由 `CareerInventory.tsx:11` 导入；与 Batch 2 #38 `AgentVoiceInput.tsx` 形成两套并行语音录入实现）。
- **目录重构建议**：将“本机离线语音听写 + 转写核对高亮”与 `AgentVoiceInput.tsx` 统一整合为通用 `features/voice/VoiceInputControl.tsx`（支持可插拔 Web Speech / 本机离线后端与多语言）。
- **缺陷与精确行号**：
  - `L11`：`markButton` 以 `key={m.start}` 为键，同起点多标记将碰撞（应改为 `${m.start}:${m.end}:${m.kind}`）。
  - `L19-25`：`onPending` 在 `useLayoutEffect` 依赖数组中，调用方若传入非稳定回调会反复触发 `input.cancel(false)`。
  - `L28-30`：硬编码仅限中文普通话（无 `t()`）。

#### #88 `apps/web/src/components/RequirementEvidencePanel.tsx`
- **行数**：459 行
- **职责**：按岗位 JD 逐条原句盘点本人工作材料（FactBase Claim）与独立换情境复测证据覆盖度，支持关联、撤回与跳转安排练习。
- **使用状态**：`ACTIVE`（由 `AgentWorkspace.tsx` 与 `JdMatchModal.tsx` 导入；2 个测试覆盖）。
- **目录重构建议**：代码整洁且完整双语化，建议迁入 `features/career/evidence/RequirementEvidencePanel.tsx` 并直接导入其专属样式 `requirement-evidence.css`。
- **缺陷与精确行号**：
  - `L1-11`（**P1 隐式 CSS 断链**）：使用 25+ 个 `.req-evidence-*` 类名却**未导入 `requirement-evidence.css`**（该 CSS 仅由 `advisor-compact.css:1` -> `AgentTaskNavigation.tsx` 间接加载；用户在 `JdMatchModal` 直接打开时若未挂载过顾问页将失去全部样式）。
  - `L40-50, L93-99`：折叠头 `headerStats` 与展开体 `RequirementReview` 重复计算 `careerTrainingRequirements`、`evidenceSources` 与 `summarizeRequirements`。
  - `L181, L451`：倒序历史列表使用数组下标 `key={i}`。
  - `L216-221`：`save()` 缺少 `mounted` 卸载检查与防连点锁 ref。

#### #89 `apps/web/src/components/StudioExercise.tsx`
- **行数**：157 行
- **职责**：导出 6 个训练套件子组件与辅助函数（`SavedTrainingEvidence`、`readableStudioAnswer`、`StudioOrderField`、`StudioResults`、`StudioOrigin`、`StudioActionPicker`）——文件中实际上**不存在名为 `StudioExercise` 的组件**。
- **使用状态**：`ACTIVE`（由 `CareerCoachWorkspace.tsx` 与 `TrainingKitPanel.tsx` 导入；1 个测试覆盖）。
- **目录重构建议**：移至 `features/career/training/` 并重命名为语义清晰的 `TrainingExerciseParts.tsx`（或按组件拆分）。
- **缺陷与精确行号**：
  - `L64-68`：`move(index, delta)` 缺少 `target < 0 || target >= items.length` 越界守卫（仅依赖按钮 `disabled`）。
  - `L1-157`：文件名 `StudioExercise.tsx` 与 6 个实际导出完全不匹配，且前缀 `Studio*` 易与 `CareerStudioWorkspace` / `AutopilotStudioWorkspace` 混淆。

#### #90 `apps/web/src/components/StudioRuntimeIcon.tsx`
- **行数**：5 行
- **职责**：对 `AgentBrandIcon` 外包一层 `<span className="studio-runtime-icon ...">`。
- **使用状态**：`ACTIVE / LEGACY_DUPLICATE`（仅由 `AutopilotStudioWorkspace.tsx` 与 `CyberJobCard3D.tsx` 使用）。
- **目录重构建议**：**直接删除此 5 行包装文件**，在 `AgentBrandIcon` 中支持 `className` / `data-studio-agent` 即可；当前 `.studio-runtime-icon` 样式亦隐式依赖 `autopilot-studio.css:6-8` 而未在此导入。

#### #91 `apps/web/src/components/StudioWritingReview.tsx`
- **行数**：53 行
- **职责**：训练套件内的“本机模型点评与本人改写”组件（`WritingReviewRecord` 与 `StudioWritingReview`）。
- **使用状态**：`ACTIVE`（由 `StudioExercise.tsx` 与 `TrainingKitPanel.tsx` 导入）。
- **目录重构建议**：迁入 `features/career/training/TrainingWritingReview.tsx`（消除 `Studio*` 命名混淆）。
- **缺陷与精确行号**：
  - `L27`：`useState(original)` 仅首次挂载同步，若父组件未加 `key` 切换题目会残留旧草稿。
  - `L49`：`draft === original` 未做 `.trim()` 归一化，仅加空格即可通过无变化校验。

#### #92 `apps/web/src/components/UnifiedCareerTaskSurface.tsx`
- **行数**：58 行
- **职责**：作为全局 `AgentSidebar` 内 `<AgentSurface name="task">` 的懒加载包装器，跨页面保活并挂载 `CareerTaskPanel`。
- **使用状态**：`ACTIVE`（由 `App.tsx` 挂载）。
- **目录重构建议**：对于通用桌面 Agent OS，应抽象为通用的 `AgentTaskSurface`（按注册的 task kind 分发任务面板），而非在全局侧栏根部写死 `CareerTaskPanel`。
- **缺陷与精确行号**：
  - `L22-27`：`hasStoredCareerTask(props.workspaceKey)` 在组件**每次渲染**同步读 `localStorage`（即使 `activated` 已为 `true`）。
  - `L27-33`（**双实例竞态**）：`activated` 一旦变 `true` 便永不卸载；当用户同时进入 `AgentWorkspace` 的任务页时，全局侧栏与主工作区将并发运行**两个 `CareerTaskPanel` 实例**，双重轮询同一任务并竞争本地存储键。
  - `L21, L50`（**跨工作区数据泄漏**）：`pinnedJob` 未随 `props.workspaceKey` 切换清空，切换简历/工作区后旧岗位信息会短暂甚至持续传入新工作区任务面板。

#### #93 `apps/web/src/components/WritingPlanReview.tsx`
- **行数**：48 行
- **职责**：`CareerTaskPanel` 在 `text_v1` 工作流 `awaiting_answer` 阶段的选材勾选与逐项事实补充确认表单（带本地未发送草稿持久化）。
- **使用状态**：`ACTIVE`（仅由 `CareerTaskPanel.tsx:21` 导入）。
- **目录重构建议**：移至 `features/career/task-panel/WritingPlanReview.tsx`。
- **缺陷与精确行号**：
  - `L10`：`const plan = task.writingPlan!;` 非空断言缺乏运行时兜底。
  - `L21`：硬编码中文占位字符串 `"保留原文"` 写入提交给 Host 的 JSON payload，英文界面下仍发送中文哨兵词。
  - `L25, L27`：`change()` 同步调用 `onChange("")`，随后 state 更新又触发 `L25` `useEffect` 再次调用 `onChange("")`，每次击键双倍触发父回调。

---

## Batch 5 阶段总结：Continuity Home、Growth / Training / MockInterview 与全量组件样式表（#94–#145，共 52 文件 / 19,796 行）

### 1. 本批核心架构诊断（面向开源通用桌面 Agent OS）
1. **高价值通用 Agent OS 资产 vs 求职领域硬编码**：
   - **`KnowledgeHubWorkspace.tsx`（362L）是本批最接近通用 Agent OS 内核的模块**：只读知识源注册表 + 本机加密凭据（OS Keychain）+ 内网可信实例策略 + `local_only` / `allow_specific_cloud` 出口锁约 90% 为领域无关能力；仅“策展参考库”页签与两处文案耦合了求职资源库。
   - **`TrainingTransferPanel.tsx`（142L）与 `TrainingKitPanel.tsx`（1,201L）**本质上是领域无关的**本地模型交互式练习与迁移复测工坊**（order / quantity / code / write 四类题型 + 条件对照复测），但被挂在 `CareerTrainingPanel`、`GrowthWorkspace` 与 `InterviewFollowUpPanel` 三处不同入口，且硬编码了 `gemma4:e2b-it-qat` 与 Ollama `0.40.15/0.40.16` 版本提示。
   - **`ContinuityHomeWorkspace.tsx`（1,266L）**试图作为 Agent OS 的“今日与目标驾驶舱（Today Cockpit）”，但数据聚合、Ready 仪表盘与四大柱入口全部硬编码为简历事实库 / JD 岗位 / 面试复测，缺乏可插拔 Dashboard Widget 注册机制。
2. **状态同步、生命周期与数据正确性 Bug（P0 / P1）**：
   - **P0 账号切换监听失效（与 `SandboxCodingLab` 同源）**：`GrowthJourneyWorkspace.tsx:41-45` 的 `subscribeIdentity` 只把 `abort` 绑定在首次 `getIdentityLease()` 的 `signal` 上；第 1 次登出/切号后信号永久处于 aborted 状态，第 2 次账号切换将**彻底不再触发** `GrowthJourneySession` 重挂。
   - **P0/P1 虚假就绪度分数**：`ContinuityHomeWorkspace.tsx:530-547` 注释宣称 `"zero synthetic metrics"`（L522），但当 `factBulletCount === 0 && issues.length === 0` 时 `verifiedRatio` 强行默认 `100`（L533-534），导致一个 0 事实、0 岗位的空白新用户一打开首页就显示 **55/100** 的就绪度得分。
   - **P1 脆弱的 DOM `MutationObserver` 休眠销毁草稿**：`GrowthWorkspace.tsx:53-66,82-84` 监听祖先 `.secondary-workspace, .cs-growth-slot` 的 `hidden` 属性，一旦隐藏就直接卸载整个活动子页签（`LearningPathWorkspace`/`TrainingKitPanel`/`AgentPlannerWorkspace`/`GrowthJourneyWorkspace`），丢失未保存草稿；且 `ContinuityHomeWorkspace.tsx:565-567` 在 `active === false` 时返回空 `<div hidden>` 同样破坏 KeepAlive 状态。
   - **P1 表单单位硬编码 & 关键边界缺陷**：`TrainingKitPanel.tsx:968-970` 对**所有** `control === "range"` 滑块硬编码单位 `{t("天", "days")}`；`MockInterviewPanel.tsx:19,33,41` 用对键序敏感的 `JSON.stringify(a) === JSON.stringify(b)` 校验服务端回执，服务端字段顺序微调即可误报“回执不属于当前工作区”；`InterviewFollowUpSummary.tsx:14,20-24` 对非法日期 `Date.parse(...) <= now` 恒为 `false` 导致 60 秒 `setInterval` 永久空转泄漏；`InterviewFollowUpPanel.tsx:22,25` 存在未捕获的 `new Date().toISOString()` `RangeError`，且时区策略（本地时间）与父组件 `CareerReplayFeedbackPanel.tsx:149`（UTC）在同一页面互相冲突。
3. **样式表系统性膨胀、死代码与特异性战争（42 个 CSS，共 16,067 行）**：
   - **10 处手工拷贝的 Design System 原语**：`.bm-spotlight-card`、`.bm-gradient-border`、`.bm-card-pattern-dots/.grid`、`.bm-icon-well`、`.bm-holo-card`（含 SVG `<feTurbulence>`）、`.bm-details-chevron`、`details::details-content` 在 `CareerStudioWorkspace.css`、`career-coach-layout.css`、`growth-journey-workspace.css`、`knowledge-hub.css`、`training-kit.css` 中被完整复制 5–10 遍（总计 >850 行重复 CSS），甚至 `knowledge-hub.css:316-320` 重复声明全局 Houdini `@property --bm-beam-angle`。
   - **单文件多代覆写与大规模死 CSS**：
     - `agent-guide.css`（461L）含 **67 个 `!important`**，经 grep 核实 **12/26 个类（~170 行 / 37%）为 0 引用的彻底死代码**（`.agent-radar-*`、整段 `.cyber-*`、`.agent-pane-enter`、`.agent-fade-in`、`.agent-step-active`、`.agent-shimmer-bg`、`.bm-btn-press`），而 `agent-task-workspace.css:28-32` 甚至还在用 `!important` 给已死亡的 `.cyber-stream-badge .cyber-skip-btn` 打补丁。
     - `agent-companion.css`（957L）在同文件内将 `.agent-companion-provider`、`.agent-provider-mark`、`.agent-companion-chat`、`.agent-companion-chat-thread` **反复覆写三次**（L61/300/894 等），并泄漏 unscoped `.tone-*` 与 `.is-spinning`。
     - `CareerStudioWorkspace.css`（120L）、`advisor-compact.css`（88L，45 个 `!important`）、`agent-task-workspace.css`（40L，16 个 `!important`）均保留了长达 4,500–6,500 字符的单行压缩旧样式，再在下方逐条覆写。
     - `career-coach-layout.css`（562L）与 `career-coach-workspace.css`（202L）被同一组件同时导入并互相覆写；`continuity-home.css`（2,000L）与 `knowledge-hub.css`（1,419L）将 `@media` 与 `@container desktop-content` 断点大段复制。
   - **极端脆弱的 DOM/Tailwind 耦合与可访问性/动效缺口**：
     - `studio-workbench.css:473-517,602-693` 与 `studio-materials.css:75-98` 依赖 `.fact-editor>div:first-child>div:first-child>div`、`button[class~="text-white"]`、甚至 `[class*="bg-[#27282f]"]` 等编译期 Tailwind 任意值子串选择器，任何重构都会静默破坏暗黑模式。
     - `agent-top-bar-status.css:83` 的 `prefers-reduced-motion` 把 `animation: none` 写在了 `.agent-status-dot` 上而非实际承载无限脉冲动画的 `.agent-status-dot::after`（L39/43），**减动效规则实际未生效**；且 L28/30 `outline: none` 无 `:focus-visible` 兜底。
     - 全局 `z-index` 缺乏统一标尺：`agent-pet-wardrobe`（75）< `agent-companion`（80）< `star-hud`（140）< `chatgpt-composer-popover`（240）< `betterme-agent-center`（1300）。
     - 跨模块隐藏依赖：`advisor-compact.css:1` 用 `@import "./requirement-evidence.css"` 隐式拉入 1,044 行样式；`studio-workbench.css`（1,179L）与 `studio-materials.css`（185L）在 `main.tsx` 全局静态加载而非随简历工作台按需加载。

---

### 2. Batch 5 逐文件台账（#94–#145，52 / 52 文件）

| # | 文件路径 | 行数 | 状态（grep 核验） | 角色定位 | 核心缺陷 / 架构问题（精确 1-based 行号） | 拆分方案（>=600L 必填）与目录重构 / 更好替代 |
|---|---|---|---|---|---|---|
| 94 | `apps/web/src/components/CareerArchitectureLab.css` | 127 | `ACTIVE` (`CareerArchitectureLab.tsx`) | 架构白板 SVG 画布与故障推演样式 | L26 使用 `.dark .architecture-lab` 与全站 `html[data-theme="dark"]` 规范不一致；L65/115 含 2 处 `!important`；缺应用内 `data-reduced-motion` 开关（仅 L127 `@media`）。 | 迁至 `features/architecture-lab/ArchitectureLab.css`，统一 `html[data-theme="dark"]` 与 `data-reduced-motion` 规则。 |
| 95 | `apps/web/src/components/CareerLayoutPanel.css` | 71 | `ACTIVE` (`CareerLayoutPanel.tsx`) | 简历版面测量与自动调版面板样式 | 整体紧凑，保留 L64-66 离屏真实测量约束与 L71 `@media print` 隐藏；缺应用内 `data-reduced-motion` 规则（L70 仅 `@media`）。 | 迁至 `features/career/layout/CareerLayoutPanel.css`；统一引用 `--ui-*` 替代 `--clp-*` 二次重映射。 |
| 96 | `apps/web/src/components/CareerPrivacyLocalPanel.css` | 9 | `ACTIVE` (`CareerPrivacyLocalPanel.tsx`) | 本机隐私防火墙子面板样式 | L1 硬编码深色半透明 `rgba(18, 32, 48, .1)` 缺少亮/暗主题 token 区分；L4 `:not(.ctr-check)` 跨文件耦合 `CareerTrustPanel.css`。 | 迁至 `features/privacy/LocalPrivacyFirewall.css`（OS 级隐私基建），消除跨文件类耦合。 |
| 97 | `apps/web/src/components/CareerReplayFeedbackPanel.css` | 50 | `ACTIVE` (`CareerReplayFeedbackPanel.tsx`) | Checkpoint 回放与面试复盘面板样式 | L1 混用旧 token `--border-color/--panel-background/--text-primary`（而非 `--ui-*`）；L9/20/24/26/28/29 硬编码大量裸十六进制色值；缺应用内 `data-reduced-motion` 规则。 | 迁至 `features/replay/SessionReplayPanel.css` 并统一至 `--ui-*` 语义 token（保留其优秀的 L50 `forced-colors` 支持）。 |
| 98 | `apps/web/src/components/CareerStudioWorkspace.css` | 120 | `ACTIVE` (`App.tsx`, `CareerStudioWorkspace.tsx`) | 9-Tab 求职工坊主样式 | **严重多代叠加**：L3 为 >5,000 字符的单行压缩旧样式，紧接着 L27-75 将 `.career-studio/.cs-header/.cs-step-card/.cs-tabs/.cs-primary` 全部重写覆盖并堆砌 14 个 `!important`（L3/11/24/70/71/99/100）；L43-56 拷贝 `.bm-icon-well/.bm-spotlight-card/.bm-gradient-border` 原语；L4-5 越界定义外壳 `.cs-advisor-slot/.secondary-workspace:has(...)`；L77-96 与 L103-120 `@container` 重复。 | 拆出外壳槽位到 `app-shell/shell-slots.css`；删除 L1-26 历史单行冗余与 L43-56 拷贝原语（复用 `design-system/primitives.css`）；迁至 `features/career/studio/`。 |
| 99 | `apps/web/src/components/CareerTrustPanel.css` | 4 | `ACTIVE` (`CareerTrustPanel.tsx`) | Trust / MCP / Privacy / Publication 控制台样式 | L2 为 ~4,500 字符的单行压缩 CSS，极难 code review 与 git diff；缺应用内 `data-reduced-motion` 支持（L4 仅 `@media`）。 | 格式化展开并迁至 `features/trust-console/TrustConsole.css`（作为通用 Agent OS MCP/Privacy 控制台基础样式）。 |
| 100 | `apps/web/src/components/ContinuityHomeWorkspace.tsx` | 1266 | `ACTIVE` (`workspace-preload.ts`) | Agent OS 首页“今日与目标中枢”驾驶舱 | **P0/P1 虚假指标 bug（L530-547）**：注释写 `"zero synthetic metrics"`（L522），但 L533-534 在 `factBulletCount===0 && issues.length===0` 时令 `verifiedRatio=100`，使空白新用户得分虚高至 **55/100**；**P1 卸载/切号竞态（L360-379, L247）**：`refreshLocalSnapshots` 无 `AbortController`、无卸载守卫、无 `ownerId` 身份订阅；**P1 KeepAlive 销毁（L565-567）**：`active===false` 返回 `<div hidden>` 丢弃筛选/滚动/展开状态；L925 `new Date(task.updatedAt)` 未校验 Invalid Date；L559 `todayStamp` 在 render 期直接构造 `new Date()`；L255-358 为全仓第 6 份 copy-paste 聚光灯/全息 rAF 引擎；L986 `.is-Strong` 大小写拼写怪异（与 CSS L1065 一致但违背规范）；L42 跨模块导入 `./autopilot/autopilot-telemetry`。 | **拆分计划（>=600L）**：迁至 `features/home/`，改造为领域无关的 Agent OS Today Cockpit 壳 + 可注册 Widget Pack，拆为 6 文件：① `ContinuityHomeWorkspace.tsx`（~160L 壳 + Widget 槽位）；② `useContinuityData.ts`（~200L 订阅身份租约 + Abort 安全聚合 + 修复 0 事实 `verifiedRatio=0`）；③ `ContinuityHeroDial.tsx`（~180L）；④ `ContinuityMetricsStrip.tsx`（~140L）；⑤ `ContinuityInbox.tsx`（~260L 统一行动队列）；⑥ `ContinuitySideTelemetry.tsx`（~180L）+ `ContinuityPillarsGrid.tsx`（~140L）；rAF 统一抽入 `hooks/usePointerSpotlight.ts`。 |
| 101 | `apps/web/src/components/GrowthJourneyWorkspace.tsx` | 292 | `ACTIVE` (`GrowthWorkspace.tsx`) | 4 步结构化练习闭环（合成示范 / 本机演示）工作台 | **P0 身份订阅泄漏/失效（L41-45）**：`subscribeIdentity` 仅绑定首次 `getIdentityLease().signal`，第 2 次切号永不触发 `GrowthJourneySession` 重挂；L171-179 挂载 `useEffect` 将 `scope.lease.signal` 传给 `load(id, true)` 而非卸载 `controller.signal`；L215-216 `loadExample()` 在英文界面硬塞中文示例；L229 导出 JSON 同步 0ms `URL.revokeObjectURL`；L48-112 重复 copy-paste 全息/聚光灯 rAF 逻辑；L151-162 同步回读强耦合草稿存储键名（L19）。 | 迁至 `features/growth/GrowthJourneyWorkspace.tsx`；用通用 `useIdentityPrincipal()` hook 修复切号 bug；改用异步延迟 revoke；复用 `usePointerSpotlight`。 |
| 102 | `apps/web/src/components/GrowthWorkspace.tsx` | 121 | `ACTIVE` (`workspace-preload.ts`; `App.tsx:1732,1791` 双重挂载) | 成长工作区 4-Tab 容器（学习路径 / 互动练习 / Agent 规划 / 结构化示范） | **P1 脆弱的 DOM `MutationObserver` 休眠（L53-66, L82-84）**：监听祖先 `.secondary-workspace, .cs-growth-slot` 的 `hidden` 属性，切换页面即卸载整个子工作台，丢失用户未保存草稿；L38-46 只要本地存储存在 `growth-journey.active.v1` 就静默默认落入 `"synthetic"` 示范页签；L109-117 子页签切换即卸载，且 `App.tsx` 存在两处挂载点。 | 迁至 `features/growth/GrowthWorkspace.tsx`；用显式 `active` prop 取代 `MutationObserver` DOM 探查；合并 `App.tsx` 重复挂载点；将通用 `AgentPlannerWorkspace` 提升为独立 OS 一级应用。 |
| 103 | `apps/web/src/components/InterviewFollowUpPanel.tsx` | 140 | `ACTIVE` (`CareerReplayFeedbackPanel.tsx`) | 面试复盘后的复测安排与跟踪列表 | L22/L25 `new Date(item.plan.dueAt)` / `new Date(due).toISOString()` 无效日期未兜底会抛 `RangeError`；L12-14 使用本地时区格式化，与父组件 `CareerReplayFeedbackPanel.tsx:149`（UTC）在同一屏幕产生时区分裂；L107-116 `savedFeedbackId` 变化重新加载却未重置 `offset` 为 0；L98 使用数组下标 `key={i}`；100% 硬编码中文。 | 迁至 `features/career/interview/InterviewFollowUpPanel.tsx`；抽取共享 `formatLocalDateInput` 工具统一父子组件时区并防御非法日期；补齐 i18n 与稳定 key。 |
| 104 | `apps/web/src/components/InterviewFollowUpSummary.tsx` | 31 | `ACTIVE` (`InterviewFollowUpPanel.tsx`) | 复测到期进度摘要条 | **P1 定时器空转泄漏（L14, L20-24）**：若 `retestDueAt` 为无效时间字符串，`Date.parse(...) <= now` 恒为 `false`（`NaN <= now`），导致 `hasFuture` 恒为 `true` 永久挂载 60s `setInterval`；L27-30 全中文硬编码，忽略 `useUiPreferences`。 | 迁至 `features/career/interview/InterviewFollowUpSummary.tsx`；过滤 `Number.isFinite(Date.parse(due))`；接入 `t()` 双语。 |
| 105 | `apps/web/src/components/KnowledgeHubWorkspace.tsx` | 362 | `ACTIVE` (`workspace-preload.ts`) | 知识库与可信资料中心（本机源连接 + 出口锁 + 策展参考库） | **通用 Agent OS 核心资产**：90% 领域无关，L324 规范使用 `safeHref()` 值得表扬；缺陷：L95-117 `loadSources` 无 `AbortController`/卸载守卫，且依赖 `t`（L113）导致切换中英文触发多余全量网络请求；L119-148 `handleTest/handleDelete` 无卸载守卫且单一 `busyId` 允许并发竞态；L37-71 为另一份 copy-paste 聚光灯 rAF 引擎；与求职 `ResourceLibrary` 硬耦合在同页签。 | 迁至 `features/knowledge-hub/KnowledgeHubWorkspace.tsx` 作为 Agent OS 一级知识源管理应用；通过插件注册点挂载领域 `ResourceLibrary`；修复 `AbortController`、去 `t` 依赖与 `busyIds: Set<string>`。 |
| 106 | `apps/web/src/components/MockInterviewModePicker.tsx` | 24 | `ACTIVE` (`AgentWorkspace.tsx`, `JdMatchDrawer.tsx`, `MockInterviewPanel.tsx`) | 模拟面试语言（中/英）与题型（技术/行为/混合）选择器 | 简洁干净的双语选择器；隐患：L23 `languages.find(...)![locale]` 与 `tracks.find(...)![locale]` 使用非空断言，若上游枚举扩展将触发运行时崩溃。 | 迁至 `features/career/interview/MockInterviewModePicker.tsx`；用 `Record<MockInterviewLanguage, ...>` 查表替代 `find(...)!`。 |
| 107 | `apps/web/src/components/MockInterviewPanel.tsx` | 150 | `ACTIVE` (`AgentWorkspace.tsx`) | 面试攻防对练子会话（独立恢复日志、显式授权、逐题原答诊断） | 安全边界意识很强（恢复草稿绝不恢复 consent、强校验回执归属）；但存在 **P1 键序敏感校验 bug（L19, L33, L41）**：`same = (a,b) => JSON.stringify(a)===JSON.stringify(b)`，宿主 JSON 键序任意差异都会导致 `accept()` 抛异常“对练回执不属于当前资料或工作区”；L66 `client.pause(task.id)` 未传 `request.signal`；L65 `run("read")` 若遇 `running` 任务会一直阻塞 `busy=true` 直至观察流结束；L89-147 95% 文案硬编码中文（英文界面仅模式标签与 textarea 占位符变英文）；L93 `key={index}`。 | 迁至 `features/career/interview/MockInterviewPanel.tsx`；用规范化深度比较 `deepEqual` 替代 `JSON.stringify`；将只读观察态与操作 `busy` 分离；补齐双语 i18n。 |
| 108 | `apps/web/src/components/TrainingKitPanel.tsx` | 1201 | `ACTIVE` (`CareerTrainingPanel.tsx`, `GrowthWorkspace.tsx`, `InterviewFollowUpPanel.tsx`) | 交互式本机练习工坊（出题 / 试算 / 排序 / 代码沙箱 / 写作 / 迁移复测） | **P1 滑块单位硬编码 bug（L968-970）**：对所有 `control === "range"` 字段无条件显示 `{t("天", "days")}`；L224-234 `key` 直接读 `currentPrincipal()?.id`（无身份订阅）且序列化整个 `career` 对象导致频繁整棵树重置；L266 硬编码默认模型 `"gemma4:e2b-it-qat"`，L143-144 硬编码 Ollama `0.40.15/0.40.16` 版本提示；L96-113 `starters` 英文模式下仍展示中文；L1077 非空断言 `kit.dueAt!`；L933/938/944/964 使用非函数式 `setValues({ ...values, ... })`；L859 `setPlanUsed(true)` 缺 abort 检查；L1177 停止按钮清空 `plan`；~20 个 `<button>` 缺少 `type="button"`；L30-94 再次 copy-paste 全息/聚光灯 rAF 引擎。 | **拆分计划（>=600L）**：迁至通用 `features/training/` 并拆为 7 文件：① `TrainingKitPanel.tsx`（~130L 壳 + 身份订阅）；② `useTrainingWorkshop.ts`（~240L 状态机与 Host 通信）；③ `training-problems.ts`（~80L 配置化 starter/模型默认，移除硬编码 `gemma4`）；④ `TrainingAnalyzeForm.tsx`（~200L）；⑤ `TrainingExerciseRunner.tsx`（~260L，从 schema 读取 range `unit`）；⑥ `TrainingAttemptHistory.tsx`（~140L）；⑦ `TrainingLibraryShelf.tsx`（~80L）。 |
| 109 | `apps/web/src/components/TrainingTransferPanel.tsx` | 142 | `ACTIVE` (`StudioExercise.tsx`, `TrainingKitPanel.tsx`) | 换情境复测条件对照与 Agent 下一步建议面板 | 领域完全无关、双语完整的优质 Agent OS 技能验证组件；轻微缺陷：L83 使用索引 `key={i}`；L98 `key={evidenceId}` 在多条理由引用同一证据时会 key 冲突；L99 循环内线性 `evidence.find`（应建 `Map`）。 | 迁至 `features/training/TrainingTransferPanel.tsx`；用 `evidenceMap` 与复合 key `${evidenceId}-${idx}` 修复。 |
| 110 | `apps/web/src/components/advisor-compact.css` | 88 | `ACTIVE` (`AgentTaskNavigation.tsx`) | 顾问顶栏紧凑导航与双栏分割样式 | **隐式级联耦合（L1）**：`@import "./requirement-evidence.css"` 导致 `RequirementEvidencePanel.tsx` 隐式依赖 `AgentTaskNavigation.tsx`；**单行旧样式 + 特异性大战**：L2 为巨型压缩行，L4-44 立即用 `html .advisor-navigation-compact ... !important`（全文件 **45 个 `!important`**）强行覆盖；L2/L51-57/L87 越界篡改 `.os-desktop[data-page=agent] .os-stage` 等全局外壳布局。 | 移除 L1 `@import`（改由使用方直接导入）；删除 L2 被覆写的死规则与 45 个 `!important`；将外壳布局还给 `app-shell/`；迁至 `features/agent-workspace/styles/`。 |
| 111 | `apps/web/src/components/agent-base-controls.css` | 38 | `ACTIVE` (`AgentBaseControls.tsx`) | Agent 底座来源与路由流可视化控件样式 | 简洁紧凑、领域无关、含亮暗适配与双轨减动效；仅 L2-3 打包为超长单行不便 diff。 | 格式化展开并迁至 `features/agent-runtime/agent-base-controls.css`。 |
| 112 | `apps/web/src/components/agent-companion.css` | 957 | `ACTIVE` (`AgentCompanion.tsx`) | 悬浮/停靠 Agent Companion 对话与本地运行时网格样式 | **同文件三次覆写混乱**：`.agent-companion-provider`（L61/300/894）、`.agent-provider-mark`（L63/310/895）、`.agent-companion-chat`（L111/343/897）、`.agent-companion-chat-thread`（L113/367/898）在同文件反复覆写；L912-929 与 L931-954 连续出现两个重复 `@media (prefers-reduced-motion)` 块；L655-659 定义无作用域全局 `.tone-*`，L805 定义全局 `.is-spinning` 易污染全站；大量不可读极小字号 `8px/9px/9.5px`（L67/71/73/91/415/664/760）。 | **拆分计划（>=600L）**：迁至 `features/agent-companion/styles/` 并拆为 4 文件：① `companion-shell.css`（~180L 浮窗/触发球/头部）；② `companion-chat.css`（~320L 对话线程/输入框/附件）；③ `companion-runtime-grid.css`（~220L 本地 CLI 磁贴与输出区）；④ `companion-banners.css`（~140L 存储与错误横幅）；删除重复定义并将 `.tone-*`/`.is-spinning` 限定在 `.agent-companion` 作用域内。 |
| 113 | `apps/web/src/components/agent-execution-log.css` | 12 | `ACTIVE` (`AgentExecutionLog.tsx`) | Agent 执行日志与实时活动时间线样式 | 领域无关且含完整双轨减动效；仅 L10-12 压缩在 3 行内难阅读，L11 含 1 处 `!important`。 | 格式化展开并迁至 `features/agent-runtime/agent-execution-log.css`。 |
| 114 | `apps/web/src/components/agent-guide.css` | 461 | `ACTIVE` (`App.tsx`) | 全局引导高亮、雷达扫描、赛博打字机与通用动效工具类 | **grep 核实 37%（~170 行，12/26 类）为彻底死代码**：`.agent-radar-container/.agent-radar-scanline`（L75-115）、`.agent-pane-enter`（L133-135,167-176）、`.agent-fade-in`（L197-210）、`.agent-step-active`（L222-238）、`.agent-shimmer-bg`（L274-292）、整段赛博打字机 `.cyber-typing-active/.cyber-stream-badge/.cyber-skip-btn/.cyber-cursor/.cyber-glitch-dot`（L317-398）、`.bm-btn-press`（L402-408）在 `apps/web/src` 均为 **0 引用**；全文件 **67 个 `!important`**；L16/L412 `transition: all` 性能反模式；L294-315 缺应用内 `data-reduced-motion` 开关且遗漏 `.fit-ring-value/.fit-mix-seg/.agent-btn-press`；L3-7 重定义全局 `:root --agent-ease-out` 与 `agent-top-bar-status.css:4` 冲突。 | 直接删除 ~170 行死代码与赛博残留；剩余活跃规则拆入 `design-system/motion-utilities.css`（`.agent-btn-press/.agent-custom-scrollbar/.bm-tag-input`）与 `features/agent-guide/guide-beacon.css`，清零 `!important`。 |
| 115 | `apps/web/src/components/agent-help-home.css` | 29 | `ACTIVE` (`AgentHelpHome.tsx`) | Agent 帮助中心 `<dialog>` 样式 | 简洁紧凑且含 `prefers-contrast: more`（L29）；但 L14-15 混入外部组件 `.agent-guide-more` 样式并硬编码深色色值 `#bfd1c6/#d5faca`，L25-26 跨组件修饰 `.agent-sidebar-header-actions .agent-help-launcher`。 | 迁至 `features/agent-guide/agent-help-home.css`，剥离 `.agent-guide-more` 与侧栏按钮样式。 |
| 116 | `apps/web/src/components/agent-pet-launcher.css` | 1312 | `ACTIVE` (`AgentPetLauncher.tsx`) | 3D 桌面宠物悬浮停靠点与“换宠”衣橱弹窗样式 | **严重越界侵入业务页面布局（L153-196）**：在宠物样式内硬编码 `html .agent-layout:has(.os-desktop:is([data-page="atlas"],[data-page="autopilot"]))` 与 `.studio-app .studio-footer { padding-right: 128px }` / `.preview-bottom { padding-right: 124px }`（并与 `studio-workbench.css:822` 的 `92px` 互相冲突）；L698-736 为对抗全局 `[role="dialog"]` 堆砌 22 个 `!important`；L264/378 在持续呼吸的 `preserve-3d` 舞台上叠加 `filter: drop-shadow` + 4 处 `backdrop-filter: blur(16-28px)` 且**缺少 `prefers-reduced-transparency` 回退**；全文件暗色规则冗余重复 `:root[data-theme="dark"]` 与 `html[data-theme="dark"]`。 | **拆分计划（>=600L）**：将桌面宠物整体降级为可选插件 `features/desktop-pet/styles/`，拆为 4 文件：① `pet-dock-stage.css`（~280L，改由外壳提供 CSS 变量 `--os-fab-clearance` 消除跨页侵入）；② `pet-3d-rig.css`（~140L）；③ `pet-speech-particles.css`（~160L）；④ `pet-wardrobe-studio.css`（~420L，消除 `:root/html` 重复与 `!important` 并补 `prefers-reduced-transparency`）。 |
| 117 | `apps/web/src/components/agent-planner.css` | 324 | `ACTIVE` (`AgentPlannerWorkspace.tsx`) | 通用 Agent 长期目标规划器样式 | **完全缺失减动效与焦点样式**：无 `@media (prefers-reduced-motion)` 与应用内 `data-reduced-motion`（L63/67/234 有过渡与缩放）；无 `:focus-visible` 规则；L296-304 `.ap-priority-tag` 缺暗色主题适配；无移动端响应式断点（L183 `minmax(270px,1fr)` 与 L270 `min-width:220px` 在窄屏易横向溢出）。 | 迁至 `features/planner/agent-planner.css`（通用 Agent OS 模块）；补齐 `:focus-visible`、暗色语义色、减动效及 `min(100%, 270px)` 响应式保护。 |
| 118 | `apps/web/src/components/agent-reply-meta.css` | 116 | `ACTIVE` (`AgentReplyMeta.tsx`) | 回复来源/Provider/推理深度/耗时徽章条样式 | 结构清晰、领域无关、亮暗对比度与双轨减动效完善；仅 L79 `.agent-reply-live-mark { display: none }` 疑似遗留占位规则。 | 迁至 `features/agent-runtime/agent-reply-meta.css`，核查移除 `.agent-reply-live-mark` 死规则。 |
| 119 | `apps/web/src/components/agent-sidebar.css` | 211 | `ACTIVE` (`AgentSidebar.tsx`) | 全局右侧可拖拽 Agent 侧栏外壳样式 | **强耦合 4 套历史 Agent UI**：L53/61/63/70 靠超长 `:not(.siwc):not([class*="chatgpt-composer-"]):not(.clarify-option):not(.agent-speech-button)...` 排除链防样式踩踏；L100-155 深度侵入改写 `.betterme-agent-center/.agent-companion-panel/.chatgpt-agent-controls/.writing-toolbar` 内部布局；**性能隐患（L19, L29, L158-159）**：长期常驻 `will-change: width, flex-basis, transform, opacity` 且 keyframes 动画 `width`/`flex-basis`（每帧触发布局重排），并叠加 `100dvh` 范围 `backdrop-filter: blur(28px)`；L28 硬编码 `url('./desktop/assets/wallpaper.webp')`。 | 迁至 `app-shell/agent-sidebar.css`；统一侧栏内单一 Agent Surface 后删除 L100-155 跨组件覆写与长 `:not()` 链；动画改用纯 GPU `transform: translateX()`，移除常驻 `will-change` 与硬编码壁纸 URL。 |
| 120 | `apps/web/src/components/agent-speech-control.css` | 227 | `ACTIVE` (`AgentSpeechControl.tsx`) | 本地 TTS 语音朗读按钮与波形动画样式 | 领域无关、交互与双轨减动效完整；唯一冗余是几乎每条规则都重复写 `.agent-speech-button, .agent-sidebar .agent-speech-button` 来对抗侧栏按钮全局规则。 | 迁至 `features/agent-voice/agent-speech-control.css`；在 `agent-sidebar.css` 停止宽泛命中 `button` 后可删去全部 `.agent-sidebar` 重复选择器。 |
| 121 | `apps/web/src/components/agent-task-workspace.css` | 40 | `ACTIVE` (`AgentTaskNavigation.tsx`) | 顾问任务工作区与外部 Hand-off 双卡片样式 | **单行历史大杂烩 + 跨文件补丁**：L1 为 ~6,500 字符压缩单行（含 `.unified-agent-settings` 与 `.os-settings-content`），紧接着 L2-25 覆盖大部分样式；L28-32 用 `html ... !important`（全文件 16 个 `!important`）跨文件修补 `agent-guide.css`，其中 L29 修补的 `.cyber-stream-badge .cyber-skip-btn` 早已是死类。 | 迁至 `features/agent-workspace/styles/advisor-handoff.css`；删除 L1 冗余旧规则、L28-32 跨文件补丁及 `.os-settings-content` 越界规则。 |
| 122 | `apps/web/src/components/agent-top-bar-status.css` | 90 | `ACTIVE` (`AgentTopBarStatus.tsx`) | 顶栏 Agent 状态胶囊与健康度下拉菜单样式 | **P1 减动效 Bug（L39, L43, L83）**：无限脉冲动画定义在 `.agent-status-dot.dot-ready::after` 与 `.dot-probing::after`，但 L83 写的是 `.agent-status-dot { animation: none }`，**减动效下脉冲永不停止**，且缺应用内 `data-reduced-motion`；**P1 可访问性 Bug（L28, L30）**：设置 `outline: none` 却未提供 `:focus-visible`；L4 重定义 `--agent-ease-out` 与 `agent-guide.css:4` 不一致；L61 缺 `prefers-reduced-transparency`。 | 迁至 `app-shell/agent-top-bar-status.css`；修正 L83 为 `.agent-status-dot::after`、补 `:focus-visible` 与双轨减动效。 |
| 123 | `apps/web/src/components/agent-voice-input.css` | 354 | `ACTIVE` (`AgentVoiceInput.tsx`) | 本机离线语音听写托盘、按住说话与转写校对样式 | 领域无关的优质 Agent OS 语音输入样式，暗色/移动端/双轨减动效均完整；唯一冗余是反复写 `.agent-sidebar .agent-voice-*` 提升特异性对抗侧栏样式。 | 迁至 `features/agent-voice/agent-voice-input.css`（并取代 `InventoryVoice` 的重复样式）。 |
| 124 | `apps/web/src/components/agent-workflow-guide.css` | 70 | `ACTIVE` (`AgentWorkflowGuide.tsx`) | 交互式引导抽屉、聚光灯浮标与备份/阅读工具混合样式 | **5 合 1 杂糅**：将 `AgentWorkflowGuide`（L1-54）、`AgentGuideCoach`（L55-64）、`AgentBackup`（L65-67）、`AgentReaderTools`（L68-69）、`.agent-flow-status`（L70）塞入同一文件；L1-54 硬编码深森林绿 `#14251f/#d6f3aa` 无视亮暗主题；L59 `.agent-guide-coach small` 使用 `position: absolute` 但父级 `.agent-guide-coach`（L55）未设 `position: relative`；缺应用内 `data-reduced-motion`。 | 按组件拆分为 `features/agent-guide/workflow-guide.css`、`guide-coach.css` 与 `features/settings/agent-backup.css`，改用 `--ui-*` 主题 token 并给 `.agent-guide-coach` 补 `position: relative`。 |
| 125 | `apps/web/src/components/betterme-agent-center.css` | 103 | `ACTIVE` (`BetterMeAgentCenter.tsx`) | 任务中心/记忆抽屉与停靠面板样式 | L1-55（固定浮窗 `z-index: 1300`）与 L58-103（停靠平铺视图）两代样式重叠；L43-54 跨组件修改 `.agent-companion-shared-settings` 与 `.agent-companion .agent-companion-panel`；L31 缺 `prefers-reduced-motion`；L34 混用 `--color-*` 旧 token。 | 迁至 `features/agent-center/agent-center.css`；移除 L43-54 跨组件样式，用 `--z-modal` 替换魔术数 `1300`。 |
| 126 | `apps/web/src/components/career-capability-task.css` | 30 | `ACTIVE` (`CareerCapabilityTask.tsx`) | 能力任务、证据交接与简历采纳 diff 混合样式 | **暗黑模式完全损坏**：混用 `--studio-border/--border/--studio-surface/--surface` 4 套不一致变量名，且 L20-27 硬编码浅色 hex（`#fff/#315c4d/#e8f0eb/#214f40/#cbd5cf/#d9dfdc`）无任何暗色适配；将 `EvidenceItemHandoff`（L13-16）与 `ResumeProposalAdoption`（L17-30）混在同一文件。 | 随 `CareerCapabilityTask` 并入统一任务系统后删除，或迁至 `features/career/adoption/` 并全部替换为 `--ui-*` token。 |
| 127 | `apps/web/src/components/career-coach-layout.css` | 562 | `ACTIVE` (`CareerCoachWorkspace.tsx`) | 职业教练工作台 Bento 覆写与容器布局样式 | **与 #128 互相覆写的半套样式**：和 `career-coach-workspace.css`（202L，合计 764L）一起被导入，专门覆写后者的 `.coach-header/.coach-tabs/.coach-compose/.coach-result/.coach-direction-grid`；L178-263 为第 7 份 copy-paste `.bm-icon-well/.bm-spotlight-card/.bm-gradient-border/.bm-card-pattern-dots`；L3 定义 `font-size: 14px` 又在 L553 自我覆写为 `var(--workspace-body-size, 14px)`。 | 与 #128 合并重构：删去 ~90L 重复 `.bm-*` 原语与所有被覆写的旧声明，整洁保留单份 `features/career/coach/career-coach.css`（~420L）。 |
| 128 | `apps/web/src/components/career-coach-workspace.css` | 202 | `ACTIVE` (`CareerCoachWorkspace.tsx`) | 职业教练基础样式（被 #127 大量覆写） | L14-35/59/111/169 大量基础布局立即被后导入的 `career-coach-layout.css` 覆写；**同一断点重复三次**：L182 `@media (max-width:760px)` 设 `.coach-tabs` 5 列，L195 同断点立刻覆盖为 3 列，L196 又开第 3 个 `max-width:760px` 块！ | 与 #127 合并为单一 `features/career/coach/career-coach.css`，消除双文件覆盖与 3 份重复媒体查询。 |
| 129 | `apps/web/src/components/career-inventory.css` | 187 | `ACTIVE` (`App.tsx`, `CareerInventory.tsx` 重复导入) | 事实盘点向导弹窗与导入后邀请横幅样式 | 被 `App.tsx` 与 `CareerInventory.tsx` 重复导入；L1-20 用 `--color-*` 旧 token，L23-185 改用 `--ui-*` token 风格断层；L43 硬编码 Apple 字体栈；L186 缺应用内 `data-reduced-motion` 守卫。 | 移除 `App.tsx` 重复导入；统一 `--ui-*` 与 `--bm-font-ui`；迁至 `features/career/inventory/career-inventory.css`。 |
| 130 | `apps/web/src/components/career-task-panel.css` | 151 | `ACTIVE` (`CareerTaskPanel.tsx`) | 统一求职任务表单、字段分组与底部操作坞样式 | 结构是 Career CSS 中最清晰的一份；缺陷：L106-107/L116 硬编码亮色 `#047857/#b45309` 在暗色模式下对比度不足；L146 缺应用内 `data-reduced-motion`；L147-151 夹带 `WritingPlanReview.tsx` 的 `.ct-writing-*` 样式。 | 迁至 `features/career/tasks/career-task-panel.css`；提取 `writing-plan-review.css`；为状态徽章补暗色语义色。 |
| 131 | `apps/web/src/components/chatgpt-agent-controls.css` | 646 | `ACTIVE` (`ChatGptAgentControls.tsx`) | ChatGPT 账号连接卡片、多账号切换与结构化通知样式 | 领域无关的 Agent OS Provider 控制样式，容器查询完善；缺陷：**存在两段冲突/重复的 `@media (prefers-reduced-motion)`（L430-442 与 L613-637）**，后段与 L641-646 应用内减动效均漏掉了 `.chatgpt-agent-account-pill`；L6-9 混用 `--color-*` 旧 token，L451-501 通知卡片硬编码十六进制色值。 | **拆分计划（>=600L）**：迁至 `features/agent-runtime/styles/` 并拆为 2 文件：① `provider-account-controls.css`（~380L，泛化命名去 ChatGPT 单一前缀）；② `provider-notice-banner.css`（~190L，可复用的通用通知/告警条，合并减动效块并接入 `--ui-*` token）。 |
| 132 | `apps/web/src/components/chatgpt-composer-menu.css` | 1055 | `ACTIVE` (`ChatGptComposerMenu.tsx`) | 底部输入栏多 Provider 模型/账号/推理强度选择弹窗与 429 切号条样式 | 工程质量高、完全领域无关的 Agent OS 核心组件样式；缺陷：将共享 429 额度切换条 `.bm-quota-switch-bar`（L926-1015，被 Companion/Workspace 复用）耦合在此文件；L1043-1049 应用内减动效漏掉了 `.bm-chatgpt-stage-cta .siwc-continue`（L1020 有）以及 `.bm-quota-switch-pill:active`/`.bm-quota-manage-btn:active`；L163 硬编码 `z-index: 240`；L913-914 `!important` 覆盖内联宽高。 | **拆分计划（>=600L）**：泛化并迁至 `features/runtime-picker/styles/`，拆为 4 文件：① `model-picker-trigger.css`（~180L）；② `model-picker-popover.css`（~360L，使用 `--z-popover`）；③ `chatgpt-auth-stage.css`（~320L）；④ `quota-switch-bar.css`（~110L 独立共享样式）。 |
| 133 | `apps/web/src/components/continuity-home.css` | 2000 | `ACTIVE` (`ContinuityHomeWorkspace.tsx`) | 首页驾驶舱全量样式（Hero 仪表盘 / 4 列指标 / 行动收件箱 / 侧栏遥测 / 4 大柱） | **2,000 行巨型单文件 CSS**：L3-4 组件内重复 `@import "../design-system/tokens.css"` 与 `primitives.css`；L38-57/706/748/1313/1359/1496/1682 隐式依赖 `studio-materials.css` 定义的 `--studio-pill-*` 变量；L1065 `.continuity-meta-chip.is-Strong` 驼峰大小写拼写不一致；**减动效选择符遗漏且极度冗余（L1900-1966）**：遗漏 `html[data-reduced-motion="true"]` 并将 15 个选择器重复 3 遍（55 行样板）；L1705-1835 `@media` 与 L1969-2000 `@container desktop-content` 大量重复；L417 动画 SVG 上用 `filter: drop-shadow`。 | **拆分计划（>=600L）**：迁至 `features/home/styles/` 并拆为 5 文件：① `continuity-hero.css`（~420L）；② `continuity-metrics.css`（~180L）；③ `continuity-inbox.css`（~460L）；④ `continuity-telemetry.css`（~260L）；⑤ `continuity-pillars.css`（~210L）；移除重复 `@import` 与 `--studio-pill-*` 跨模块依赖，统一减动效 mixin 并消解 `@media`/`@container` 拷贝。 |
| 134 | `apps/web/src/components/growth-journey-workspace.css` | 804 | `ACTIVE` (`GrowthJourneyWorkspace.tsx`) | 4 步结构化成长闭环工作台样式 | **第 8 份 copy-paste `.bm-*` 原语（L51-177, L527-554）**：约 160 行 `.bm-icon-well/.bm-card-pattern-grid/.bm-spotlight-card/.bm-holo-card/.bm-details-chevron/::details-content` 重复实现；L151 内联 SVG `<feTurbulence>` 滤镜开销；L666-674 越界定义外壳槽位 `.cs-growth-slot`；L422-431 对 `:disabled` 堆砌 5 个 `!important`；L747-784 `@media` 与 L787-804 `@container` 重复。 | **拆分计划（>=600L）**：删去 ~160L 重复 `.bm-*` 原语（改由 `design-system/primitives.css` 统一提供），将 `.cs-growth-slot` 移入 `app-shell/shell-slots.css`；迁至 `features/growth/styles/` 并拆为 `growth-journey-shell.css`（~240L）与 `growth-journey-cards.css`（~340L）。 |
| 135 | `apps/web/src/components/interview-follow-up.css` | 66 | `ACTIVE` (`InterviewFollowUpPanel.tsx`) | 面试复测卡片与折叠详情样式 | 简洁紧凑；缺 `@media (prefers-reduced-motion)` 与应用内 `data-reduced-motion`（L41 箭头旋转过渡无守卫）；L2 跨组件微调 `.crfp-subhead h3`；L51 含 1 处 `!important`。 | 迁至 `features/career/interview/interview-follow-up.css`，补齐双轨减动效。 |
| 136 | `apps/web/src/components/knowledge-hub.css` | 1419 | `ACTIVE` (`KnowledgeHubWorkspace.tsx`, `ResourceLibrary.tsx`) | 知识库 + 求职资源库双工作区合并样式表 | **两个独立工作区强行塞进单文件**：`KnowledgeHubWorkspace`（L1-610）与 `ResourceLibrary`（L611-1087）被写在同一文件；**第 9 份 copy-paste `.bm-*` 原语（L188-346, L993-1016，~185 行）**，且 L316-320 重复声明全局 `@property --bm-beam-angle`；`.resource-tabs` 横滑淡出遮罩在 L1155、L1260、L1401 被**重复写三遍**；L123 含 `!important`。 | **拆分计划（>=600L）**：删去 ~185L 重复 `.bm-*` 原语与重复 `@property --bm-beam-angle`，拆分为两个独立模块样式：① `features/knowledge-hub/knowledge-hub.css`（~450L，通用 Agent OS）；② `features/career/resource-library/resource-library.css`（~420L，领域插件）。 |
| 137 | `apps/web/src/components/mock-interview.css` | 110 | `ACTIVE` (`MockInterviewModePicker.tsx`, `MockInterviewPanel.tsx`) | 模拟面试面板与模式切换器样式 | 整体规范、移动端适配完整；轻微缺陷：L23 含 3 个 `!important`；L90 仅 `@media (prefers-reduced-motion)` 缺应用内 `data-reduced-motion` 守卫。 | 迁至 `features/career/interview/mock-interview.css`；用提升选择器替代 L23 `!important` 并补双轨减动效。 |
| 138 | `apps/web/src/components/native-tool-connections.css` | 20 | `ACTIVE` (`NativeToolConnections.tsx`) | 本机工具连接（CLI / OAuth Device Flow）卡片样式 | 极简清爽、完全领域无关的 Agent OS 工具连接样式，零 `!important`、纯 `--ui-*` token。 | 迁至 `features/agent-runtime/native-tool-connections.css`。 |
| 139 | `apps/web/src/components/requirement-evidence.css` | 1044 | `ACTIVE` (仅由 `advisor-compact.css:1` 隐式 `@import`) | 岗位导入表单 + JD 要求证据核对工作台样式 | **隐式导入陷阱**：组件 `RequirementEvidencePanel.tsx` 未直接导入本文件，全靠 `advisor-compact.css:1` 传递拉入；将两套功能（目标岗位初始化/链接导入 L9-258, L866-1018 与要求证据面板 L260-864）合并为 1,044 行；L1020-1043 缺应用内 `data-reduced-motion` 守卫。 | **拆分计划（>=600L）**：删除 `advisor-compact.css:1` 的隐式 `@import`，改由对应组件显式导入，迁至 `features/career/evidence/` 并拆为：① `advisor-job-setup.css`（~340L）；② `requirement-evidence-panel.css`（~460L）；补双轨减动效。 |
| 140 | `apps/web/src/components/star-prompter-hud.css` | 830 | `ACTIVE` (`StarPrompterHudOverlay.tsx`) | 悬浮 STAR 面试提词器 HUD 样式 | 双极性主题与 `prefers-reduced-transparency` 做得不错；缺陷：L21/100/146 需写 `html body aside.star-hud[role="dialog"]` 对抗全局弹窗规则；L71 硬编码 `z-index: 140` 游离于统一层级体系；L785-796 粗指针目标仅 `34px`（低于 WCAG/Apple 44px）；缺应用内 `data-reduced-motion`；L26-43 & L102-119 重复将 20 个 `--ui-*` 二次重命名为 `--hud-*`。 | **拆分计划（>=600L）**：抽取通用 OS 悬浮 HUD 容器基类 `design-system/floating-hud.css`（~260L，使用 `--z-hud` 并统一 44px 触控目标），将 STAR 业务提词卡迁至 `features/career/interview/star-prompter-hud.css`（~340L）。 |
| 141 | `apps/web/src/components/studio-materials.css` | 185 | `ACTIVE` (`main.tsx` 全局静态加载) | 简历工作台液态玻璃材质与局部控件覆写 | **全局常驻 + 极端脆弱 DOM 选择器**：在 `main.tsx` 启动即全局加载，即使根本没开简历工作台；L75-98 依赖 `.fact-editor>div:first-child>div:first-child>div` 与 `button[class~="text-white"]` 脆弱结构/Tailwind 类名；L120-146 越界改写 `.agent-sidebar`/`.writing-note`；L168-173 连续写两个功能完全相同的媒体查询（`max-width:940px` 与 `max-width:840px` 均设 `border-radius:0`）；L44-52 缺 `prefers-reduced-motion`。 | 移除 `main.tsx` 全局导入，随简历工作台按需加载；用语义类名替代 `>div:first-child` 与 `[class~="text-white"]`；剥离侧栏覆写并合并重复媒体查询。 |
| 142 | `apps/web/src/components/studio-workbench.css` | 1179 | `ACTIVE` (`main.tsx` 全局静态加载) | 简历 Studio 顶栏、分栏器、FactEditor 与 A4 预览舞台全量样式 | **P1 全局静态加载 + 极度脆弱的 Tailwind 任意值选择器**：在 `main.tsx` 全局加载 1,179 行简历专属 CSS；L473-517/602-693 大量使用 `.fact-editor>div:first-child>div:first-child>div`、`span[class*="bg-emerald-100"]`、`span[class*="bg-amber-100"]`、甚至 `[class*="bg-[#27282f]"]`（L667/689），改任何一个 Tailwind 工具类即静默破坏暗黑模式；L274-300 `@container` 与 L1068-1095 `@media`、L749-781 `@container` 与 L1154-1174 `@media` 大段逐字复制；L822 `padding-right: 92px` 硬编码躲避 3D 宠物按钮（与 `agent-pet-launcher.css:195` 的 `124px` 冲突）；L166/L925 滚动弹层使用 `backdrop-filter: blur(26-28px)` 且自身无 `prefers-reduced-transparency` 回退。 | **拆分计划（>=600L）**：移出 `main.tsx` 改为简历插件路由懒加载，迁至 `features/resume-studio/styles/` 并拆为 5 文件：① `studio-chrome-bar.css`（~280L）；② `studio-split-pane.css`（~120L）；③ `studio-fact-editor.css`（~260L，全面改用显式语义 class 替换 `>div:first-child` 与 `bg-[#27282f]`）；④ `studio-preview-stage.css`（~220L）；⑤ `studio-issues-popover.css`（~180L，补透明降级与单源响应式规则）。 |
| 143 | `apps/web/src/components/training-kit.css` | 651 | `ACTIVE` (`TrainingKitPanel.tsx`) | 互动练习工坊与迁移复测报告样式 | **第 10 份 copy-paste `.bm-*` 原语（L25-175, L381-404，~170 行）**含 SVG `<feTurbulence>` 全息头条；**暗黑模式视觉缺口**：L69-76 全息标题条无暗色覆写（暗黑模式下保留浅色柔和渐变与 `rgba(255,255,255,0.84)` 高光），且 L173 硬编码 `#93C5FD` 忽略非蓝系主题；L334/566/601 含 `!important`。 | **拆分计划（>=600L）**：删除 ~170L 重复 `.bm-*` 原语（复用 `design-system/primitives.css`），为全息头补齐主题感知暗色样式；迁至 `features/training/styles/` 拆为 `training-kit-shell.css`（~220L）与 `training-exercise-transfer.css`（~240L）。 |
| 144 | `apps/web/src/components/writing-annotations.css` | 88 | `ACTIVE` (`ResumeWritingCopilot.tsx`) | 简历纸面锚定 SVG 高亮与侧栏批注连线样式 | 纸面 GPU 1:1 滚动批注设计精良；轻微问题：L63-64 用 `body:has(.os-island[data-state="expanded"])` 与 OS 灵动岛耦合；L68-70 硬编码 `#fff` 描边在暗色画布外缘略显生硬；L87 缺应用内 `data-reduced-motion` 守卫。 | 迁至 `features/resume-studio/writing-annotations.css`（其 SVG 锚定批注机制值得抽象为通用 OS Document Annotation 原语）；补应用内减动效。 |
| 145 | `apps/web/src/components/writing-workspace.css` | 25 | `ACTIVE` (`ResizableWorkspace.tsx`) | 双栏/单栏写作工作区布局切换与打印恢复样式 | 紧凑有效且 L25 打印时恢复隐藏预览面板很贴心；轻微问题：L3-13 全部前缀 `html .agent-layout` / `html .studio-app` 抬高特异性；L21 缺应用内 `data-reduced-motion`。 | 迁至 `features/resume-studio/writing-workspace.css`（或泛化为 `ui/split-pane-workspace.css`），去掉 `html` 特异性前缀。 |


---

## Batch 6 阶段总结：Web 单元测试、Fixtures 与 UI Lab（#146–#264，共 119 文件 / 17,712 行）

### 1. 本批次架构与工程质量诊断（面向开源通用桌面 Agent OS）

1. **开源前高危阻断：5 个测试文件硬编码创始人真实 PII / 真实履历 / NDA 客户名，1 个测试与生产共享第三方版权 IP**：
   - `apps/web/tests/evidence-grounded-workflow.test.tsx:22-55`：直接嵌入真实姓名 `张海东 / Haidong Zhang`、真实 GitHub `https://github.com/nanfengovo`、真实雇主 `中科新松有限公司 / SIASUN`、真实在职起止 `2025-09`–`2026-11` 以及真实半导体 NDA 客户 `SanDisk`、`NXP` 与 `40 台 AGV` 细节。
   - `apps/web/tests/boutique-outreach-advisor.test.ts:10,13,59,61,62`：将真实姓名 `张海东` 与 `https://github.com/nanfengovo` 直接写死进 `assert.equal` / `assert.match`。
   - `apps/web/tests/autopilot-sandbox-upgrade.test.tsx:68,75`：在 `ownerA` 与 `sampleFactBase` 中嵌入真实姓名 `张海东 / Haidong Zhang`。
   - `apps/web/tests/agent-p0-interaction.test.tsx:422-494`：完整写入与创始人履历吻合的简历样本（`中科新松 / Siasun`、`大界机器人 / Dajie Robotics`、`江苏电子信息职业学院`、`2025-05..2025-08`、`ASP.NET 8 / ABP vNext`、`上海 20-28K 大专`）。
   - `apps/web/tests/proactive-import-agent.test.tsx:74-114,222`：虽替换了姓名/邮箱/手机号，仍保留真实雇主与时间段（`中科新松`、`大界机器人 2025-05..2025-08`、`RCS 调度平台`、`20-28K`、`离职证明写明协商一致解除`）。
   - `apps/web/tests/chatgpt-ui.test.tsx:430-503`：测试桌宠角色使用 `Pixar` 商标名与 `慢羊羊村长` 动画 IP 名称，开源发布前需替换为原创中性角色名。

2. **Happy-DOM 样板大规模复制粘贴与 `globalThis` / `registerHooks` 泄漏**：
   - 本批 85 个测试中超过 35 个 `.test.tsx` 各自手写 25–45 行 `registerHooks`（CSS stub）+ `new Window()` + `Object.defineProperty(globalThis, ...)` + `flush()` 样板。
   - **完全未恢复 `globalThis` 且/或未关闭 Happy-DOM 的文件（15 个）**：`#151, #152, #153, #154, #157, #160, #167, #169, #181, #199, #205, #213, #222, #223, #224`。
   - **恢复了 `globalThis` 但从未调用 `cssHook.deregister()` 导致模块加载钩子堆积的文件（14 个）**：`#147, #159, #162, #163, #165, #168, #170, #196, #197, #202, #212, #219, #221, #230`。
   - 相比之下，`#155 agent-hook-lifecycle.test.tsx`、`#176 career-coach-hook.test.tsx`、`#186 career-layout-panel.test.tsx`、`#187 career-privacy-local-ui.test.tsx`、`#211 mock-interview-http.test.tsx`、`#215 requirement-evidence-flow.test.tsx`、`#226 training-kit-panel.test.tsx` 做到了规范清理，应将其收口为一个共享测试助手 `apps/web/tests/helpers/dom-env.ts`。

3. **虚假自信断言、源码正则反模式锁死与慢速墙钟定时**：
   - **空过风险（P1）**：`#169 agent-workspace.test.tsx:1041-1052` 用 `if (openWebLink) { ... }` 与 `if (clipboardBtn) { ... }` 包裹核心断言；若平台验证错误卡根本没渲染，测试直接静默通过！
   - **锁死架构坏味道**：`#161 agent-setup-ui-polish.test.tsx:24-25` 用正则把 Batch 5 检出的隐式 CSS 耦合 `@import "./requirement-evidence.css";` 和 `max-height:100%!important` 焊死为必须通过的断言；`#148 agent-brand-icon.test.tsx:22` 写死 4 个 WebP 文件精确字节总和 `40582`；`#162:398-409` 与 `#163:313-318,343-351` 正则匹配压缩 CSS 与 `App.tsx` JSX 原文；`#226 training-kit-panel.test.tsx:173` 写死 Ollama 精确版本号 `/0\.40\.15 \/ 0\.40\.16/`。
   - **真实墙钟等待拖慢单测**：`#224:143`（`delay(3000)`）、`#219:149,168`（累计 2.51s）、`#193:119`（`delay(1300)`）、`#191`（7 处 `delay(130)`）、`#202:73`（每次 `flush()` 等 `15ms`）、`#167:106`（`setTimeout(80)`）。
   - **跨包越界测试**：`#174, #188, #201, #211, #223, #224` 直接用相对路径导入 `../../agent-host/src/*`；`#175` 直接导入 `../../../packages/core/src/ai/client.ts`。应将服务端/核心单测归位对应包，或设立根级 `tests/integration/`。
   - **测试盲区与 Batch 1–5 P0/P1 缺陷一一印证**：`#170` 未测 Node `#16`/`#19`（漏过 `autopilot-pipeline-mappers.ts` vs `autopilot-stage-projector.ts` P0 冲突）；`#205` 未测账号切换（漏过 `GrowthJourneyWorkspace.tsx:41-45` P0）；`#219` 仅测 1 次账号切换而非 2 次（漏过 `SandboxCodingLab.tsx:67-71` P0）；`#207` 未测非法日期（漏过 `InterviewFollowUpSummary.tsx:14,20-24` P1 定时器泄漏）。

4. **`tests/ui-lab/*`（33 文件）与 `fixtures/career-coach-practice.ts` 历史演化堆积**：
   - `scripts/run-unit-tests.mjs:16-17` 自动执行全部 85 个 `apps/web/tests/*.test.{ts,tsx}`（故 `#146–#230` 全部 `ACTIVE`）。
   - 经全仓 `rg` 核实，33 个 `tests/ui-lab/*` 文件横跨 **11 个硬编码本地端口**（`5192, 5193, 5197, 5201, 5203, 5231, 5273, 5297, 5299, 5316, 5423`）和 **11 个独立 `output/*-cache` 目录**。其中仅 **9 个文件**被现役脚本或自动化冒烟测试消费：`#239 career-coach-live.config.ts`（`package.json:15` `dev:isolated`）、`#251–#253 chatgpt-task-live.*`（5 个 `apps/desktop/tests/*-smoke.cjs`）、`#254–#256 growth-loop-live.*`（`growth-loop-smoke.cjs` + 3 个 `learning-*.config.ts`）、`#249–#250 chatgpt-plan.*`（`apps/agent-host/tests/chatgpt-browser-host.ts:37`）。其余 **24 个 `ui-lab` 文件** 均为 2026-10-29 至 2026-11-11 的一次性验收遗留（8 个全仓 0 引用，16 个仅见于历史 `docs/reports/*.md`）。
   - `#251 chatgpt-task-live.config.ts:22,56` 创建 `os.tmpdir()/betterme-account-browser-*` 后在 `close` 回调中遗漏 `rm(directory)`（持续泄漏临时目录）；`#231 fixtures/career-coach-practice.ts:15-24` 无任何代码引用，却在 fixture 文件内顶层注册 9 个 `node:test` 用例。

---

### 2. Batch 6 大文件专项审计与拆分方案（>=600 行，共 8 文件）

#### #151 `apps/web/tests/agent-companion-output.test.tsx`（734 行）
- **使用状态**：`ACTIVE`（`scripts/run-unit-tests.mjs:17` 自动执行）。
- **职责**：验证 `AgentCompanion` 的语音播报、恢复与草稿保留、简历引用、简历读取授权开关、图片附件与语音输入交互。
- **缺陷与精确行号**：
  - `L10-47`（**资源与全局污染**）：`registerHooks`、`dom`、`globalThis` 描述符均未保存/恢复，也没有 `after()` 调用 `dom.happyDOM.abort()` 或 `deregister()`。
  - `L254`（**跨用例状态污染 Bug**）：设置模块级变量 `reduceMotionPreference = true` 后从未在用例末尾或 `afterEach` 重置，导致后续用例的动效偏好取决于执行顺序。
  - `L116-118`：展开 `{...{sendChat: widgetChat}}` 后又立刻覆写 `sendChat: async ...`，存在冗余重复 prop。
- **拆分方案（>=600 行强制拆分）**：提取共享 `tests/helpers/dom-env.ts` 后按能力拆为 4 文件：`agent-companion-speech.test.tsx`、`agent-companion-consent.test.tsx`、`agent-companion-attachments.test.tsx`、`agent-companion-recovery.test.tsx`。

#### #153 `apps/web/tests/agent-execution-visualizer.test.tsx`（740 行）
- **使用状态**：`ACTIVE`（`scripts/run-unit-tests.mjs:17`）。
- **职责**：混杂 4 个不相关模块：纯状态机 `execution-state.ts`（L93-243）、`ReasoningTracePanel`/`ToolCallTimeline`（L245-411）、`PixelCrabCompanion`（L413-505）、`AgentReplyMeta`+`AgentCompanion` 实时追踪（L507-667）及完全错位的 `AgentWorkspace` HTTP 409 草稿保留测试（L669-740）。
- **缺陷与精确行号**：
  - `L1-60`：未保存/恢复 `globalThis`，未调用 `registerHooks.deregister()`，未关闭 `dom`。
  - `L93-243`：纯函数状态机测试被迫承担整个 Happy-DOM + React 启动开销。
  - `L669-740`：`AgentWorkspace` 409 冲突用例与执行可视化器毫无关系，应迁回 `agent-workspace` 测试组。
- **拆分方案（>=600 行强制拆分）**：拆为 `execution-state.test.ts`（零 DOM 纯单测）、`agent-execution-visualizer.test.tsx`、`pixel-crab-companion.test.tsx`，将 L669-740 迁入 `agent-workspace-chat.test.tsx`。

#### #157 `apps/web/tests/agent-p0-interaction.test.tsx`（618 行）
- **使用状态**：`ACTIVE`（`scripts/run-unit-tests.mjs:17`）。
- **职责**：混杂 4 个子系统回归：`AgentMarkdownRenderer` 表格、全局顾问澄清卡片、`AgentActionCardSchema`/`AdvisorRecoverySchema` 契约、`createResumeAgentContext` + `StrategyBriefingCanvas`。
- **缺陷与精确行号**：
  - `L422-494`（**P0 开源隐私泄漏**）：硬编码高度吻合创始人真实履历的简历数据（`中科新松/Siasun`、`大界机器人/Dajie Robotics`、`江苏电子信息职业学院`、`2025-05..2025-08`、`ASP.NET 8 / ABP vNext`、`上海 20-28K 大专`），必须脱敏为完全虚构样例。
  - `L10-59`：未恢复 `globalThis`、`fetch`、未注销 `registerHooks`、未关闭 `dom`。
- **拆分方案（>=600 行强制拆分）**：拆为 `agent-markdown-table.test.tsx`、`advisor-clarification-cards.test.tsx`、`resume-agent-context.test.ts`（纯单测，换虚构数据）、`strategy-briefing-canvas.test.tsx`。

#### #169 `apps/web/tests/agent-workspace.test.tsx`（1,304 行）
- **使用状态**：`ACTIVE`（`scripts/run-unit-tests.mjs:17`）。
- **职责**：覆盖 `AgentWorkspace.tsx`（3,081 行巨石组件）的 18 项端到端 UI 行为：外部协作、学习/面试跳转、恢复不重发、岗位切换与延迟分析/审阅隔离、浏览器扩展同步、简历提案核验写回、Docker 静态提取、拖拽分栏、原始图片上传、停止生成与续写、职业成长交接。
- **缺陷与精确行号**：
  - `L10-14, L16, L44-46, L58-128, L158`（**全局污染泄漏**）：`registerHooks` 从未 `deregister()`，`globalThis` 15 个属性与 `globalThis.fetch` 被覆盖后从未恢复，`dom.happyDOM.abort()` 从未调用（`L158` 仅 unmount `root`）。
  - `L1041-1052`（**P1 虚假自信空过测试**）：`if (openWebLink) { ... }` 与 `if (clipboardBtn) { ... }` 将全部核心断言包裹在条件分支内，且 mock `fetch` 对 `/api/jd/extract` 默认返回 `200 { ok: true }`（L127），平台验证错误卡不出现时测试照样绿灯通过！
  - `L850-852, L971-973, L1035-1037`：用 `for (let i = 0; i < 15..20; i++) await nextTurn()` 硬转事件循环，易受微任务时序抖动影响。
- **拆分方案（>=600 行强制拆分）**：配合 `AgentWorkspace.tsx` 拆分，按子领域拆为 5 个聚焦套件：`agent-workspace-recovery.test.tsx`、`agent-workspace-jd-intake.test.tsx`（修正 L1041-1052 必断断言）、`agent-workspace-proposals.test.tsx`、`agent-workspace-chat.test.tsx`、`agent-workspace-handoff.test.tsx`。

#### #170 `apps/web/tests/autopilot-sandbox-upgrade.test.tsx`（694 行）
- **使用状态**：`ACTIVE`（`scripts/run-unit-tests.mjs:17`）。
- **职责**：捆绑测试 5 个不同层级模块：中国个税/年终奖临界点纯数学（L147-173）、预置微应用去虚假案例与 STAR 投影（L175-192）、权限弹窗+`SandboxedAppHost`+`StarPrompterHudOverlay`（L194-319）、`AutopilotStudioWorkspace` 20 节点与 Agent 解析（L321-511）、JD 注入清洗与节点状态投影（L513-694）。
- **缺陷与精确行号**：
  - `L68, L75`（**P1 创始人 PII 泄漏**）：`ownerA` 与 `sampleFactBase` 使用创始人真实姓名 `"张海东"` / `"Haidong Zhang"`。
  - `L12-16`：`registerHooks` 未保存句柄与注销（不过 `L139-145` 规范恢复了 `globalThis` 并调用 `win.happyDOM.abort()`）。
  - `L525-640`（**覆盖盲区**）：仅检验了节点 `#02/#03/#04/#06/#07/#08/#18/#20`，漏检 `#16`/`#19`，未能拦截 Batch 3 发现的 `autopilot-pipeline-mappers.ts:66,78` 与 `autopilot-stage-projector.ts:341,357` P0 映射冲突。
- **拆分方案（>=600 行强制拆分）**：拆为 `compensation-economics.test.ts`（零 DOM 纯算）、`sandbox-microapp-host.test.tsx`、`autopilot-stage-projector.test.ts`（零 DOM 纯算，补齐 20 节点全覆盖）、`autopilot-studio-workspace.test.tsx`（脱敏虚构用户）。

#### #181 `apps/web/tests/career-coach-workspace.test.tsx`（809 行）
- **使用状态**：`ACTIVE`（`scripts/run-unit-tests.mjs:17`）。
- **职责**：覆盖 `CareerCoachWorkspace` 6 大模式、内嵌模式、统一 Agent 后台存活、授权撤销中止、计划采纳门禁、刷题/模拟面试重试、训练工坊绑定与证据快照。
- **缺陷与精确行号**：
  - `L18-31, L114-115`（**全局污染泄漏**）：`registerHooks`、`globalThis`、`globalThis.fetch` 均未恢复，也未调用 `dom.happyDOM.abort()`。
  - `L447-521`（**错位纯单测**）：整段 75 行测试纯函数 `addCareerTrainingEvidence` 与 `repository.save`，未挂载任何组件，应迁至纯单测 `career-growth-loop.test.ts`。
  - `L754, L806`（**墙钟定时抖动**）：使用真实 `setTimeout(40)`/`setTimeout(50)` 配合 `requestTimeoutMs: 15/20`，高负载下易偶发超时失败，应改用 `t.mock.timers`。
  - `L168-175`：直接读入两份生产 CSS 文件断言 `getComputedStyle(consent).width === "16px"`，对样式重构敏感。
- **拆分方案（>=600 行强制拆分）**：拆为 `career-coach-navigation.test.tsx`、`career-coach-interview-drill.test.tsx`、`career-coach-proposals.test.tsx`、`career-coach-training-binding.test.tsx`，并将 L447-521 迁入 `career-growth-loop.test.ts`。

#### #202 `apps/web/tests/chatgpt-ui.test.tsx`（620 行）
- **使用状态**：`ACTIVE`（`scripts/run-unit-tests.mjs:17`）。
- **职责**：同时测试 4 个组件：`ChatGptComposerMenu`（含浮层定位纯算法）、`ChatGptAgentControls`、`AgentTopBarStatus`、以及完全不相关的 `AgentPetLauncher` 桌宠状态机（L430-521）。
- **缺陷与精确行号**：
  - `L430-521`（**错位测试 + 版权风险**）：将 3D 桌宠（`AgentPetLauncher` + `pet-media-store`）塞在 `chatgpt-ui.test.tsx` 中，且断言第三方商标/IP 名称 `Pixar`、`慢羊羊村长`（L430, L483）。
  - `L70-75`（**性能拖累**）：每次 `flush()` 硬等 `setTimeout(15)`，全文件几十次点击累计白白消耗近 1 秒。
  - `L5, L10-16`：全局引入 `fake-indexeddb/auto` 且 `registerHooks` 未注销（`L117-123` 规范清理了 Happy-DOM 与 `originals`）。
- **拆分方案（>=600 行强制拆分）**：拆为 `chatgpt-composer-menu.test.tsx`、`chatgpt-agent-controls.test.tsx`、`agent-pet-launcher.test.tsx`（迁至可选桌宠插件包并移除第三方 IP 名称），`flush()` 改用 `setImmediate`。

#### #226 `apps/web/tests/training-kit-panel.test.tsx`（670 行）
- **使用状态**：`ACTIVE`（`scripts/run-unit-tests.mjs:17`）。
- **职责**：覆盖 `SavedTrainingEvidence`、`TrainingKitPanel`、`TrainingTransferPanel` 的 Ollama 版本提示、自主工坊作答/动作选择、开放写作点评与改写、复测草稿保护与账号切换、迁移建议、面试专项练习联动。
- **缺陷与精确行号**：
  - `L80-87`：清理规范（`css.deregister()` + `dom.happyDOM.abort()` + `descriptors` 还原），是良好范例。
  - `L173`（**脆弱版本硬编码**）：断言报错文案精确包含 `/0\.40\.15 \/ 0\.40\.16/`，Ollama 版本升级即破坏单测。
  - `L41-670`：单文件串联 7 条超长端到端工作流，夹具构造冗长重复。
- **拆分方案（>=600 行强制拆分）**：抽出共用 `tests/fixtures/training-kit.ts` 夹具工厂，拆为 `training-kit-plan-build.test.tsx`、`training-kit-writing-review.test.tsx`、`training-kit-transfer.test.tsx`、`training-kit-interview-link.test.tsx`。

---

### 3. Batch 6 完整 File-by-File Ledger（#146–#264 其余 111 文件逐项台账 + 大文件交叉索引）

| # | 文件路径 | 行数 | 使用状态 | 核心职责 | 缺陷与精确行号 | 目录重构与替代建议 |
|---|---|---|---|---|---|---|
| 146 | `apps/web/tests/agent-backup.test.ts` | 59 | `ACTIVE` (`test:unit`) | Agent 备份校验、归并、不可变性与运行中任务拒绝纯单测 | 无显著缺陷，纯 Node 执行快速干净。 | 归入 `apps/web/tests/agent-os/agent-backup.test.ts`。 |
| 147 | `apps/web/tests/agent-base-controls.test.tsx` | 149 | `ACTIVE` (`test:unit`) | `AgentBaseControls` 底座路由切换、中止与中英文覆盖 | `L8` `registerHooks` 未注销；`L55` `flush` 使用 `setTimeout(0)`。 | 复用统一 `helpers/dom-env.ts`；迁至 `tests/agent-os/`。 |
| 148 | `apps/web/tests/agent-brand-icon.test.tsx` | 40 | `ACTIVE` (`test:unit`) | `AgentBrandIcon` 图标资源与渲染校验 | `L22` 脆弱断言：`assert.equal(bytes, 40582)` 写死 4 张 WebP 精确字节和，任意重压缩即挂。 | 改为断言文件非空且 `< 50KB` 预算上限。 |
| 149 | `apps/web/tests/agent-chat-client.test.ts` | 76 | `ACTIVE` (`test:unit`) | `agent-chat-client` HTTP/内核契约（预算、图片、冲突、暂停围栏、切号） | 覆盖扎实；轻微：`L58` 使用 `delay(10)` 墙钟等待。 | 归入 `tests/agent-os/`。 |
| 150 | `apps/web/tests/agent-client-run.test.ts` | 48 | `ACTIVE` (`test:unit`) | 退役 `startLocalAgentRun`/`startCareerWorkflow` 拒绝与分片 SSE 解析 | 无显著缺陷，干净纯单测。 | 待退役方法删除后同步移除兼容测试。 |
| 151 | `apps/web/tests/agent-companion-output.test.tsx` | 734 | `ACTIVE` (`test:unit`) | `AgentCompanion` 语音/恢复/引用/授权/附件（>=600L，见上方专项） | `L10-47` 泄漏 hooks/DOM/`globalThis`；`L254` `reduceMotionPreference` 污染后续用例；`L116-118` 重复 `sendChat`。 | 按上方方案拆为 4 个聚焦文件并接入 `helpers/dom-env.ts`。 |
| 152 | `apps/web/tests/agent-companion-redesign.test.tsx` | 516 | `ACTIVE` (`test:unit`) | `AgentCompanion` 精简界面、多窗口存储冲突恢复、503 重试 | `L6-66` 仅恢复 `fetch`，泄漏 `registerHooks`/`dom`/`globalThis`；`L60` 用 `setTimeout(10)` 拖慢执行。 | 接入 `helpers/dom-env.ts`；将冗余夹具并入拆分后的 companion 测试组。 |
| 153 | `apps/web/tests/agent-execution-visualizer.test.tsx` | 740 | `ACTIVE` (`test:unit`) | 执行状态机 + 可视化面板 + 像素蟹 + 错位 409 用例（>=600L，见上方专项） | `L1-60` 泄漏 hooks/DOM/`globalThis`；`L93-243` 纯函数背负 DOM；`L669-740` 错位测试 `AgentWorkspace`。 | 按上方方案拆为 3 文件 + 迁移 409 用例。 |
| 154 | `apps/web/tests/agent-guide.test.ts` | 39 | `ACTIVE` (`test:unit`) | `executeAgentGuide` XSS 注入防护单测 | 变更 `globalThis` 但缺 `after()` 还原与 `dom.happyDOM.abort()`。 | 接入 `helpers/dom-env.ts`。 |
| 155 | `apps/web/tests/agent-hook-lifecycle.test.tsx` | 101 | `ACTIVE` (`test:unit`) | StrictMode 挂载与过期探测中止测试 | **模范测试**：`L40-45` 完整注销 `css.deregister()`、关闭 Happy-DOM 并还原全部 `globalThis` 描述符。 | 作为 `helpers/dom-env.ts` 参考范本。 |
| 156 | `apps/web/tests/agent-host-dev.test.ts` | 160 | `ACTIVE` (`test:unit`) | Vite 开发态 `agent-host` 守护进程生命周期单测 | `L153, L157` 使用墙钟 `setTimeout(28)` 匹配 `healthIntervalMs: 5`，CI 负载高时存在偶发竞态。 | 改用 `t.mock.timers` 或确定性事件信号。 |
| 157 | `apps/web/tests/agent-p0-interaction.test.tsx` | 618 | `ACTIVE` (`test:unit`) | Markdown 表格 + 澄清卡 + Schema + 策略画布（>=600L，见上方专项） | **P0**：`L422-494` 硬编码创始人真实履历细节；`L10-59` 泄漏 hooks/DOM/`globalThis`/`fetch`。 | 立即脱敏并按上方方案拆为 4 文件。 |
| 158 | `apps/web/tests/agent-planner-workspace.test.tsx` | 333 | `ACTIVE` (`test:unit`) | 真实 `AgentPlansService` + 临时目录集成测试，验证通用 OS 计划能力 | 良好释放 `tmpDirs` 与 `hooks.deregister()`；轻微：`L51` `setTimeout(40)` 较慢，`L119-123` 未恢复 `globalThis` 描述符。 | 归入 `tests/agent-os/planner/` 并补全 `globalThis` 还原。 |
| 159 | `apps/web/tests/agent-reader-settings-visibility.test.tsx` | 73 | `ACTIVE` (`test:unit`) | `DesktopSettings` 工具页中止与过期结果丢弃测试 | `L8` `registerHooks` 未注销；全局副作用导入 `fake-indexeddb/auto`。 | 接入 `helpers/dom-env.ts`。 |
| 160 | `apps/web/tests/agent-reply-meta.test.tsx` | 122 | `ACTIVE` (`test:unit`) | `AgentReplyMeta` 提供方标签与 URL 归一化测试 | 缺少 `after()` 清理，泄漏 `registerHooks`/`dom`/`globalThis`。 | 接入 `helpers/dom-env.ts`；其中 URL 纯函数测试可零 DOM 执行。 |
| 161 | `apps/web/tests/agent-setup-ui-polish.test.tsx` | 123 | `ACTIVE` (`test:unit`) | 顾问初始化视图布局与样式检查 | `t.after` 清理良好；**坏味道锁死**：`L24-25` 用正则把隐式耦合 `@import "./requirement-evidence.css";` 与 `max-height:100%!important` 焊死为必须存在！ | 解除 `requirement-evidence.css` 隐式耦合后移除该源码正则测试，改用渲染/交互断言。 |
| 162 | `apps/web/tests/agent-sidebar-resize.test.tsx` | 409 | `ACTIVE` (`test:unit`) | 侧栏拖拽/键盘/Chromium 双击零 React 重渲染确定性 rAF 测试 | 质量极高；轻微：`L7` `registerHooks` 未注销；`L398-409` 正则匹配压缩 CSS 原文。 | 归入 `tests/agent-os/sidebar/`，改用 `CSSStyleSheet` 解析替代字符正则。 |
| 163 | `apps/web/tests/agent-sidebar.test.tsx` | 360 | `ACTIVE` (`test:unit`) | 侧栏多插槽、引导聚光灯、授权与焦点返回测试 | `L9` `registerHooks` 未注销；`L313-318, L343-351` 正则断言压缩 CSS 与 `App.tsx` JSX 源码结构（重构即碎）。 | 归入 `tests/agent-os/sidebar/`，将 `App.tsx` 源码正则替换为组件集成断言。 |
| 164 | `apps/web/tests/agent-storage-recovery.test.ts` | 81 | `ACTIVE` (`test:unit`) | Agent IndexedDB 恢复、多窗冲突与配额保护纯单测 | 无显著缺陷，`finally` 规范恢复全局状态。 | 归入 `tests/agent-os/storage/`。 |
| 165 | `apps/web/tests/agent-task-ledger.test.tsx` | 81 | `ACTIVE` (`test:unit`) | `AgentTaskLedger` 预算、整组暂停、旧账关联与账号切换测试 | `L9` `registerHooks` 未注销；`L49` `setTimeout(5)` 轮询等待。 | 归入 `tests/agent-os/tasks/`。 |
| 166 | `apps/web/tests/agent-task-runtime.test.tsx` | 40 | `ACTIVE` (`test:unit`) | `useAgentTaskRuntime` 选择与失效单测 | 干净规范，`after()` 完整清理。 | 归入 `tests/agent-os/tasks/`。 |
| 167 | `apps/web/tests/agent-top-bar-status.test.tsx` | 132 | `ACTIVE` (`test:unit`) | `AgentTopBarStatus` 状态胶囊单测 | **较粗糙遗留测试**：`L15-16` `(globalThis as any)` 永久污染且未设 `IS_REACT_ACT_ENVIRONMENT`；`L64, L128` `root.unmount()` 未包在 `act()` 与 `finally` 内；`L106` 墙钟 `setTimeout(80)`；未注销 hooks 与 DOM。 | 重写为基于 `helpers/dom-env.ts` 的规范单测。 |
| 168 | `apps/web/tests/agent-tutorial.test.tsx` | 219 | `ACTIVE` (`test:unit`) | 新手引导状态机、减弱动效、监听器零泄漏与视口夹紧测试 | 质量高（`L56` 专门断言 `mediaListeners.size === 0`）；轻微：`L7` hooks 未注销；`L208, L215` 写死像素算术（`376px`/`452px`/`409px`）。 | 归入 `tests/agent-os/tutorial/`，像素断言放宽为边界不变量。 |
| 169 | `apps/web/tests/agent-workspace.test.tsx` | 1304 | `ACTIVE` (`test:unit`) | `AgentWorkspace` 全量 18 项 UI 回归（>=600L，见上方专项） | `L10-14, L44-46, L58-128, L158` 泄漏 hooks/DOM/`globalThis`/`fetch`；**P1** `L1041-1052` `if` 吞掉核心断言；`L850, L971, L1035` 15–20 次 `nextTurn` 硬循环。 | 按上方方案拆为 5 文件并修复空过断言。 |
| 170 | `apps/web/tests/autopilot-sandbox-upgrade.test.tsx` | 694 | `ACTIVE` (`test:unit`) | 个税 + 微应用沙箱 + HUD + 20 节点工坊大杂烩（>=600L，见上方专项） | **P1** `L68, L75` 含创始人真名 `张海东 / Haidong Zhang`；`L12-16` hooks 未注销；漏测 `#16`/`#19` 节点冲突。 | 脱敏并按上方方案拆为 4 文件，补齐 20 节点映射回归。 |
| 171 | `apps/web/tests/autopilot-telemetry.test.ts` | 43 | `ACTIVE` (`test:unit`) | `selectNodeKernelTasks` 与切号 fetch 围栏纯单测 | 无显著缺陷，规范调用 `activatePrincipal(undefined)`。 | 随 `autopilot` 迁入 `tests/career/autopilot/`。 |
| 172 | `apps/web/tests/betterme-agent-kernel.test.ts` | 193 | `ACTIVE` (`test:unit`) | OS 级 `BetterMeAgent` 内核全生命周期、授权撤回、冲突与 3 分钟超时 | **标杆纯单测**：零 DOM、零泄漏，使用 `t.mock.timers`（L160）精准验证 180s 超时。 | 归入 `tests/agent-os/kernel/`。 |
| 173 | `apps/web/tests/boutique-outreach-advisor.test.ts` | 82 | `ACTIVE` (`test:unit`) | `assessBoutiqueOutreach` 精品外企/学历门槛与语言错配评估 | **P0 开源隐私泄漏**：`L10, L13, L59, L61, L62` 将创始人真名 `张海东` 与真实 GitHub `https://github.com/nanfengovo` 写死在夹具与断言中！ | 替换为合成占位名与 `https://example.invalid/portfolio`；迁入 `tests/career/`。 |
| 174 | `apps/web/tests/career-candidate-twin-diagram.test.ts` | 40 | `ACTIVE` (`test:unit`) | 数字孪生 SVG 生成、XSS 转义与上限拒绝测试 | `L4` **跨包越界导入** `../../agent-host/src/candidate-twin/diagram-html.js`；本身逻辑严谨，正常调用 `happyDOM.abort()`。 | 迁回 `apps/agent-host/tests/candidate-twin-diagram.test.ts`。 |
| 175 | `apps/web/tests/career-coach-cancellation.test.ts` | 37 | `ACTIVE` (`test:unit`) | `fetchChatCompletion` 中止传播与隐私脱敏消息测试 | `L3` **跨包越界导入** `../../../packages/core/src/ai/client.ts`。 | 迁回 `packages/core/tests/ai-client-cancellation.test.ts`。 |
| 176 | `apps/web/tests/career-coach-hook.test.tsx` | 277 | `ACTIVE` (`test:unit`) | `useCareerCoach` 串行队列、重载排空、卸载保留与冲突恢复 | **标杆并发 Hook 测试**：`L45` 完整还原 `descriptors` 并中止 Happy-DOM，并发竞态覆盖极佳。 | 归入 `tests/career/coach/`。 |
| 177 | `apps/web/tests/career-coach-live-config.test.ts` | 27 | `ACTIVE` (`test:unit`) | 校验 `dev:isolated` 5193 回环配置与 Vite 插件白名单 | 干净有效，直接证明 `ui-lab/career-coach-live.config.ts` 为现役配置。 | 归入 `tests/config/`。 |
| 178 | `apps/web/tests/career-coach-model.test.ts` | 400 | `ACTIVE` (`test:unit`) | `createCoachGenerator` / `coachOutputSchema` 协议边界、Ollama schema、预算与防占位评分 | 纯单测质量很高，`L18` `afterEach(() => mock.restoreAll())` 干净。 | 归入 `tests/career/coach/`。 |
| 179 | `apps/web/tests/career-coach-state.test.ts` | 145 | `ACTIVE` (`test:unit`) | `career-coach/state` 不可变状态机、幂等性、破除 80/240 上限与周逾期 | 无显著缺陷，纯单测清晰快速。 | 归入 `tests/career/coach/`。 |
| 180 | `apps/web/tests/career-coach-storage.test.ts` | 145 | `ACTIVE` (`test:unit`) | 内存 + 模拟 IndexedDB 双适配器 CAS、版本冲突与损坏只读保护 | 无显著缺陷，`L59, L144` 规范在 `finally` 还原 `globalThis.indexedDB`。 | 归入 `tests/career/coach/`。 |
| 181 | `apps/web/tests/career-coach-workspace.test.tsx` | 809 | `ACTIVE` (`test:unit`) | `CareerCoachWorkspace` 全模式 UI 回归（>=600L，见上方专项） | `L18-31, L115` 泄漏 hooks/DOM/`globalThis`/`fetch`；`L447-521` 错位纯单测；`L754, L806` 墙钟超时抖动。 | 按上方方案拆为 4 文件 + 迁移纯单测 + 接入 `dom-env.ts`。 |
| 182 | `apps/web/tests/career-growth-loop.test.ts` | 172 | `ACTIVE` (`test:unit`) | 目标确认、规范指纹、计划归档、练习判分、3MB 配额与自适应面试 | 无显著缺陷，纯单测严谨完整。 | 归入 `tests/career/coach/`。 |
| 183 | `apps/web/tests/career-inventory.test.ts` | 20 | `ACTIVE` (`test:unit`) | `inventorySource` 排序与联系方式/原始导入隔离 | 简洁无缺陷。 | 归入 `tests/career/inventory/`。 |
| 184 | `apps/web/tests/career-job-observation.test.ts` | 17 | `ACTIVE` (`test:unit`) | `parseCareerJobObservation` 薪资与时区严格校验 | 简洁无缺陷；建议补充测试 `CareerJobObservationEditor.tsx:14` 缺 `^` 锚点边界。 | 归入 `tests/career/studio/`。 |
| 185 | `apps/web/tests/career-layout-model.test.ts` | 196 | `ACTIVE` (`test:unit`) | `createCareerLayoutModelAdapter` SHA-256、锚点收窄、7 项语义复核与闭环失败 | 严谨无缺陷的纯单测。 | 归入 `tests/career/layout/`。 |
| 186 | `apps/web/tests/career-layout-panel.test.tsx` | 203 | `ACTIVE` (`test:unit`) | `CareerLayoutPanel` 测量、差异勾选复测、PDF/DOCX 最终产物哈希校验 | `L64` 完整清理 hooks/DOM/`originals`；轻微：`L61` `delay(10)` 轮询，`L129-135` 源码正则查 CSS。 | 归入 `tests/career/layout/`。 |
| 187 | `apps/web/tests/career-privacy-local-ui.test.tsx` | 78 | `ACTIVE` (`test:unit`) | `CareerPrivacyLocalPanel` & `CareerTrustPrivacy` StrictMode 与本地检索授权 UI | 规范完整清理（`L24` `deregister()` + `cancelAsync()` + `originals`）。 | 随隐私网关提升迁入 `tests/agent-os/privacy/`。 |
| 188 | `apps/web/tests/career-replay-feedback-ui.test.tsx` | 230 | `ACTIVE` (`test:unit`) | 真实 SQLite `StudioArtifactStore` + `CareerReplayFeedbackPanel` 检查点分叉/规则侧写 | `L10-11` 跨包导入 `../../agent-host/src/career-studio/*`；`L94` 完整清理 + 临时目录删除；`L226-230` 用 `CSSStyleSheet` 做样式守卫良好。 | 拆为前端组件单测与根级 `tests/integration/replay-feedback.test.tsx`。 |
| 189 | `apps/web/tests/career-studio-adoption.test.ts` | 80 | `ACTIVE` (`test:unit`) | `buildCareerEvidenceStatement` & `buildCareerLayoutDocument` 纯单测 | 严谨无缺陷。 | 归入 `tests/career/studio/`。 |
| 190 | `apps/web/tests/career-studio-analysis.test.tsx` | 95 | `ACTIVE` (`test:unit`) | `CareerAnalysisPanel` `spatial`/`committee` 表单上限与 `outcome_unknown` 对账 | 规范完整清理（`L30`），无显著缺陷；可补 `CareerAnalysisPanel.tsx:72` 行号 `<1` 与 `CareerAnalysisPanel.tsx:131` `NaN` 回归测试。 | 归入 `tests/career/studio/`。 |
| 191 | `apps/web/tests/career-studio-layout-lifecycle.test.tsx` | 221 | `ACTIVE` (`test:unit`) | `CareerStudioWorkspace` 正式采纳冻结面板、跨切号/换稿防晚回执串扰 | 清理规范（`L79`）；轻微：7 处 `delay(130)` 等待组件 100ms 写入宽限期，拖慢约 1s。 | 归入 `tests/career/studio/`，改为可注入 `graceMs` 或 fake timers。 |
| 192 | `apps/web/tests/career-studio-layout.test.ts` | 125 | `ACTIVE` (`test:unit`) | 排版投影、受保护词元、子集语义校验与自 CAS 回执纯单测 | 无显著缺陷。 | 归入 `tests/career/layout/`。 |
| 193 | `apps/web/tests/career-studio-workspace.test.tsx` | 212 | `ACTIVE` (`test:unit`) | `CareerStudioWorkspace` 范围锁定、轮询取消、StrictMode 与高光收件箱 | 清理规范（`L104`）；轻微：`L119` 真实等待 `delay(1300)` 触发 1s 轮询。 | 归入 `tests/career/studio/`，为轮询暴露 `pollIntervalMs`。 |
| 194 | `apps/web/tests/career-task-client.test.ts` | 44 | `ACTIVE` (`test:unit`) | `createCareerTaskClient` 身份边界、回执校验与共享任务过滤 | 简洁无缺陷。 | 归入 `tests/career/tasks/`。 |
| 195 | `apps/web/tests/career-task-facts.test.ts` | 49 | `ACTIVE` (`test:unit`) | `approveCareerTaskStatement` 归属校验与 `isCareerTailoringRequest` 意图识别 | 简洁无缺陷。 | 归入 `tests/career/tasks/`。 |
| 196 | `apps/web/tests/career-task-panel-redesign.test.tsx` | 274 | `ACTIVE` (`test:unit`) | `CareerTaskPanel` 改版（原地贴 JD、全选、就绪条、先选经历再贴 JD） | `L12-16` `registerHooks` 未注销（`L120-126` 正确清理 DOM 与 `globalThis`）。 | 归入 `tests/career/tasks/` 并可与 `#197` 共享夹具。 |
| 197 | `apps/web/tests/career-task-panel.test.tsx` | 439 | `ACTIVE` (`test:unit`) | `CareerTaskPanel` 16 项全生命周期（选材、语义核查确认、回执恢复、预算） | `L13` `registerHooks` 未注销；未覆盖 `antigravity`/`native` 选择（漏过 Batch 4 P0 `CareerTaskPanel.tsx:113-135`）。 | 归入 `tests/career/tasks/`，补 `useAgentTaskRuntime` 覆盖。 |
| 198 | `apps/web/tests/career-task-reconciliation.test.ts` | 50 | `ACTIVE` (`test:unit`) | `inspectCareerTaskWorkspace` 无指针回执对账与事实防伪纯单测 | 简洁无缺陷。 | 归入 `tests/career/tasks/`。 |
| 199 | `apps/web/tests/career-trust-panel.test.tsx` | 153 | `ACTIVE` (`test:unit`) | 数字胶囊发布、MCP 表单双审批、隐私流水线、图示公开与键盘 Tab 导航 | `L6, L10, L15` 泄漏 `registerHooks` 与 `globalThis`（`after()` 仅卸载与 `abort()`，未还原 `globalThis`）。 | 随组件拆分拆为 `tests/agent-os/mcp/`、`tests/agent-os/privacy/` 与 `tests/career/trust/`。 |
| 200 | `apps/web/tests/chatgpt-client.test.ts` | 27 | `ACTIVE` (`test:unit`) | 退役 `generateChatGptWritingReply` 拒绝与 429 限额状态 | 简洁无缺陷。 | 归入 `tests/agent-os/chatgpt/`。 |
| 201 | `apps/web/tests/chatgpt-task-facades-http.test.ts` | 67 | `ACTIVE` (`test:unit`) | 真实 `agent-host` + ChatGPT OAuth 夹具驱动 4 大客户端门面共享根账 | `L9-19` 跨包导入 `../../agent-host/src/server` 与 fixtures；`L66` 清理完整。 | 迁至根级 `tests/integration/chatgpt-task-facades.test.ts`。 |
| 202 | `apps/web/tests/chatgpt-ui.test.tsx` | 620 | `ACTIVE` (`test:unit`) | `ChatGptComposerMenu` + `ChatGptAgentControls` + 错位 `AgentPetLauncher`（>=600L，见上方专项） | `L430-521` 错位测试桌宠并含 `Pixar`/`慢羊羊村长` IP 风险；`L73` `setTimeout(15)` 拖慢执行；`L10-16` hooks 未注销。 | 按上方方案拆为 3 文件并做 IP 脱敏。 |
| 203 | `apps/web/tests/evidence-grounded-workflow.test.tsx` | 213 | `ACTIVE` (`test:unit`) | 离线体检、NDA 敏感词分语种扫描、提案与双语重构编译门禁 | **P0 严重隐私/NDA 泄漏**：`L22-55` 嵌入创始人真名 `张海东/Haidong Zhang`、真 GitHub `nanfengovo`、真雇主 `中科新松/SIASUN`、真日期与真实半导体 NDA 客户 `SanDisk`/`NXP`/`40 台 AGV`！且文件无任何 JSX 却用 `.tsx` 后缀，`L6, L212` 仅为凑数导入 `projectedResumeToDocx`。 | 立即全量替换为虚构公司/客户名，重命名为 `.test.ts`，移除无用 `projectedResumeToDocx` 导入。 |
| 204 | `apps/web/tests/growth-journey-client.test.ts` | 71 | `ACTIVE` (`test:unit`) | `createGrowthJourneyClient` 归属、409 不重试与切号拒绝 | 简洁无缺陷。 | 归入 `tests/career/growth/`。 |
| 205 | `apps/web/tests/growth-journey-workspace.test.tsx` | 298 | `ACTIVE` (`test:unit`) | `GrowthJourneyWorkspace` 6 阶段中英文、草稿边界、幂等恢复与配额耗尽 | `L12-14, L18-23, L91` 泄漏 `registerHooks` 与 `globalThis`（`after()` 仅 `dom.happyDOM.abort()`）；未测切号（漏过 Batch 5 P0 `GrowthJourneyWorkspace.tsx:41-45`）。 | 归入 `tests/career/growth/`，接入 `dom-env.ts` 并补切号测试。 |
| 206 | `apps/web/tests/identity-agent-tasks.test.ts` | 74 | `ACTIVE` (`test:unit`) | `BetterMeAgent` `A→B→A` 租约中止与延迟内存加载拒绝纯单测 | 严谨无缺陷。 | 归入 `tests/agent-os/kernel/`。 |
| 207 | `apps/web/tests/interview-follow-up-summary.test.tsx` | 27 | `ACTIVE` (`test:unit`) | `InterviewFollowUpSummary` SSR 到期复测统计单测 | `L7` 变更 `globalThis.React` 未还原；未测非法 `retestDueAt`（漏过 Batch 5 P1 60s 定时器泄漏）。 | 补测非法日期并恢复 `globalThis.React`。 |
| 208 | `apps/web/tests/inventory-refinements.test.ts` | 46 | `ACTIVE` (`test:unit`) | `inventoryRefinements` 精确字段/绑定防串话纯单测 | 简洁无缺陷。 | 归入 `tests/career/inventory/`。 |
| 209 | `apps/web/tests/inventory-speech-assets.test.ts` | 38 | `ACTIVE` (`test:unit`) | 离线普通话 Vosk 资源 SHA-256 与 Windows `autocrlf` 校验 | 依赖外部 `git` 命令；开源提示：将 ~40MB 级 `small-cn-0.22.tar.gz` 离线语音包直接提交进主仓库大幅拖慢 clone，建议改为按需首次下载+校验 SHA-256。 | 归入 `tests/assets/`。 |
| 210 | `apps/web/tests/live-platform-auto-import-evidence.test.ts` | 92 | `ACTIVE` (`test:unit`) | `enrichSnapshotCompaniesAndOffices` 前台采集不越界补齐地理信息单测 | 干净，`L70, L91` 规范还原 `fetch`。 | 归入 `tests/career/atlas/`。 |
| 211 | `apps/web/tests/mock-interview-http.test.tsx` | 168 | `ACTIVE` (`test:unit`) | 真实 `agent-host` + `AgentWorkspace` + `JdMatchDrawer` + 模拟面试全链路 | `L13-15` 跨包导入 `../../agent-host/`；`L33, L146-149` 清理规范；轻微：`L70` `delay(20)` 轮询。 | 迁至根级 `tests/integration/mock-interview.test.tsx`。 |
| 212 | `apps/web/tests/native-tool-connections.test.tsx` | 122 | `ACTIVE` (`test:unit`) | `NativeToolConnections` StrictMode、英文全覆盖、密钥清空与 Claude OAuth | `L7` `registerHooks` 未注销；`L39` `setTimeout(0)`（`L51` 规范还原 `originals` 与中止 Happy-DOM）。 | 归入 `tests/agent-os/native-tools/`。 |
| 213 | `apps/web/tests/os-continuity-and-hub.test.tsx` | 313 | `ACTIVE` (`test:unit`) | `shell-bus`、`ContinuityHomeWorkspace` 与 `KnowledgeHubWorkspace` 回归 | `L28-50, L66-68` `setupDom` 覆盖 19 个 `globalThis` 属性却从未在 `after()` 中还原（仅注销了 `hooks`）；`L199-203` 夹具使用真实公司名 `中微半导体`。 | 归入 `tests/career/continuity/`，接入 `dom-env.ts` 并替换为虚构公司名。 |
| 214 | `apps/web/tests/proactive-import-agent.test.tsx` | 266 | `ACTIVE` (`test:unit`) | 离线导入初诊 + `AgentCompanion` 零模型直达策略画布测试 | 清理规范（`L146-153`）；**P0 创始人真实履历泄漏**：`L74-114, L222` 虽脱敏了姓名邮箱，但保留真实雇主与时间段（`中科新松/Siasun`、`大界机器人/Dajie Robotics 2025-05..2025-08`、`20-28K`、`RCS 调度平台`、`离职证明写明协商一致解除`）。 | 替换为完全虚构的通用行业履历；归入 `tests/career/`。 |
| 215 | `apps/web/tests/requirement-evidence-flow.test.tsx` | 169 | `ACTIVE` (`test:unit`) | `RequirementEvidencePanel` 工作材料/复测关联、撤回与导入导出往返 | 质量高，`L61-68` `t.after` 完整卸载、关 DOM 并还原 `previousGlobals`。 | 归入 `tests/career/evidence/`。 |
| 216 | `apps/web/tests/requirement-evidence.test.ts` | 105 | `ACTIVE` (`test:unit`) | `withRequirementEvidence` 与快照恢复覆盖度纯单测 | 严谨无缺陷，`L87` 规范 `controller.dispose()`。 | 归入 `tests/career/evidence/`。 |
| 217 | `apps/web/tests/reviewed-writing-export.test.ts` | 23 | `ACTIVE` (`test:unit`) | `reviewedWritingText` 确定性 Markdown 导出与不一致拒绝纯单测 | 简洁无缺陷。 | 归入 `tests/career/writing/`。 |
| 218 | `apps/web/tests/sandbox-coding-client.test.ts` | 73 | `ACTIVE` (`test:unit`) | `sandboxCodingClient` & `buildSandboxedMicroApp` 鉴权与契约纯单测 | 干净规范，`L9` `afterEach` 还原 `fetch` 与身份。 | 归入 `tests/agent-os/sandbox/`。 |
| 219 | `apps/web/tests/sandbox-coding-lab.test.tsx` | 171 | `ACTIVE` (`test:unit`) | `SandboxCodingLab` & `MicroAppPermissionModal` 交互与连续修复轮询 | `L8` `registerHooks` 未注销；`L149, L168` 真实 `setTimeout(1260/1250)` 拖慢 2.5s；`L84-93` 仅测 1 次切号而非 2 次（漏过 Batch 3 P0 `SandboxCodingLab.tsx:67-71`）。 | 归入 `tests/agent-os/sandbox/`，补 2 次切号测试并用可注入轮询间隔替换 2.5s 真实等待。 |
| 220 | `apps/web/tests/sandbox-offer-projection.test.ts` | 17 | `ACTIVE` (`test:unit`) | `sandboxOfferProjection` 最小化授权投影纯单测 | 简洁无缺陷。 | 归入 `tests/career/sandbox/`。 |
| 221 | `apps/web/tests/star-prompter-hud-ui.test.tsx` | 168 | `ACTIVE` (`test:unit`) | `StarPrompterHudOverlay` 主题/语言/折叠/CSS 隔离测试 | `L9-13` `registerHooks` 未注销（`L39-45` 规范关闭 DOM 与还原 `prevGlobals`）；`L51-61` 跨 3 个 CSS 文件做源码正则校验。 | 归入 `tests/career/hud/`。 |
| 222 | `apps/web/tests/studio-agent-identity.test.tsx` | 71 | `ACTIVE` (`test:unit`) | `AutopilotStudioWorkspace` 空态无演示数据 + `AutopilotNodeInspector` 遥测过滤 | `L7, L10-12` 泄漏 `registerHooks` 与 `globalThis`（无 `after()` 还原与 `dom.happyDOM.abort()`）。 | 接入 `helpers/dom-env.ts` 并并入拆分后的 `autopilot-studio-workspace.test.tsx`。 |
| 223 | `apps/web/tests/studio-analysis-http.test.ts` | 139 | `ACTIVE` (`test:unit`) | 真实 `agent-host` 驱动布局改写/架构提问/技能映射共享根账集成测试 | `L9-12` 跨包导入 `agent-host`；`L22-23` 覆盖 `globalThis` 且从未还原/关闭 `dom`。 | 迁至根级 `tests/integration/studio-analysis.test.ts` 并补 `after()` 清理。 |
| 224 | `apps/web/tests/studio-committee-http.test.ts` | 201 | `ACTIVE` (`test:unit`) | 真实 `agent-host` 招聘委员会多角色配额、暂停与 Windows 原子替换竞争测试 | `L11-14` 跨包导入 `agent-host`；`L18-19` 污染 `globalThis` 且未关闭 `dom`；`L143` 含 3 秒真实 `delay(3000)` 拖慢单测。 | 迁至根级 `tests/integration/studio-committee.test.ts`，缩短或参数化 `delay(3000)`。 |
| 225 | `apps/web/tests/studio-materials.test.ts` | 36 | `ACTIVE` (`test:unit`) | `studio-materials.css` 语法、无障碍与 `main.tsx` 导入顺序守卫 | 简洁干净，规范调用 `window.happyDOM.abort()`。 | 归入 `tests/styles/`。 |
| 226 | `apps/web/tests/training-kit-panel.test.tsx` | 670 | `ACTIVE` (`test:unit`) | 训练工坊 7 大端到端交互流（>=600L，见上方专项） | `L80-87` 清理规范；`L173` 写死 Ollama 精确版本 `/0\.40\.15 \/ 0\.40\.16/`；单文件体量过大。 | 按上方方案拆为 4 文件并抽出共用夹具工厂。 |
| 227 | `apps/web/tests/writing-anchor.test.ts` | 51 | `ACTIVE` (`test:unit`) | `quoteWritingText` / `writingTextRange` 跨全部简历模板双语锚点测试 | 干净无缺陷，规范 `dom.happyDOM.abort()`。 | 归入 `tests/career/writing/`。 |
| 228 | `apps/web/tests/writing-annotations.test.ts` | 156 | `ACTIVE` (`test:unit`) | 批注色调 WCAG 4.5:1 对比度计算、打印隐藏与确定性几何连接线测试 | 高质量测试，`L61-64` 规范 `finally` 还原。 | 归入 `tests/career/writing/`。 |
| 229 | `apps/web/tests/writing-grounding.test.ts` | 57 | `ACTIVE` (`test:unit`) | `parseWritingReply` 反数字拼接/反夸大归属/反虚构上线防幻觉纯单测 | 严谨干净。 | 归入 `tests/career/writing/`。 |
| 230 | `apps/web/tests/writing-workspace-layout.test.tsx` | 111 | `ACTIVE` (`test:unit`) | `ResizableWorkspace` 确定性 rAF 与 `ResizeObserver` 窄屏切换测试 | `L7` `registerHooks` 未注销（`L45` 规范还原 `originals` 与中止 DOM）。 | 归入 `tests/agent-os/layout/`。 |
| 231 | `apps/web/tests/fixtures/career-coach-practice.ts` | 25 | `UNUSED`（仅历史报告 `career-coach-real-model-2026-10-29.md:36` 提及，0 代码引用） | 历史真模型验收用合成练习提交代码（状态机 `transition`） | `L15-24` 在 `fixtures/` 文件内顶层注册 9 个 `node:test` 用例——若被其他测试 import 会产生测试注册副作用；且全仓无任何脚本/代码引用。 | 删除或转为纯 `.txt`/纯函数样本（若需保留评估样本则迁入 `evals/`）。 |
| 232 | `apps/web/tests/ui-lab/agent-panel.config.ts` | 22 | `UNUSED`（仅 `docs/reports/agent-panel-polish-2026-11-11.md:38` 提及，0 脚本/测试引用） | 端口 `5297` 独立无代理布局验收 Vite 配置 | 与其他 10 个 `ui-lab/*.config.ts` 高度重复；`L18` 硬编码 `desktop-boundaries.html`，独占 `output/agent-panel-vite-cache`。 | 合并入单一参数化 UI Lab 服务或随历史验收删除。 |
| 233 | `apps/web/tests/ui-lab/agent-routing.html` | 1 | `UNUSED`（仅 `docs/reports/unified-agent-routing-2026-11-05.md:62` 提及） | 统一底座路由合成验收 HTML 壳 | 一次性历史验收页面，未纳入自动化测试或 npm script。 | 合并入统一 Story/UI-Lab 入口或清理。 |
| 234 | `apps/web/tests/ui-lab/agent-routing.tsx` | 71 | `UNUSED`（仅由 `#233` 引用） | 渲染 `AgentBaseControls` + `NativeToolConnections` 的内存合成验收页 | 与 `#259 native-tools.tsx` 大量重复（`L17-23` 几乎复制同一份 capability 夹具）。 | 与 `#259` 合并为统一底座可视化 Story 或删除。 |
| 235 | `apps/web/tests/ui-lab/agent-sidebar-app.html` | 3 | `UNUSED`（仅 `docs/onboarding.md:67` 与 2026-11-02 历史报告提及） | 端口 `5231` 正式 App 侧栏布局隔离验收 HTML | 未纳入任何 npm script 或 CI 验收。 | 合并入统一隔离预览入口。 |
| 236 | `apps/web/tests/ui-lab/agent-sidebar-app.ts` | 22 | `UNUSED`（仅由 `#235` 引用） | 强制校验 `127.0.0.1:5231`、拦截 `/api/` 并注入合成文档后启动 `src/main` | `L4` 强耦合死端口 `5231`，且无对应专属 config（需手工拼 `resume-layout.config.ts --port 5231`）。 | 改为通用 `--isolated-demo` 启动参数替代零散 HTML 入口。 |
| 237 | `apps/web/tests/ui-lab/agent-window.html` | 1 | `UNUSED`（全仓 0 外部引用） | `DesktopWindow` 缩放草稿回归 HTML 壳 | 全仓无任何代码、脚本或文档引用。 | 清理删除（已有单测覆盖 `DesktopWindow`）。 |
| 238 | `apps/web/tests/ui-lab/agent-window.tsx` | 17 | `UNUSED`（仅由 `#237` 引用） | 最小 `DesktopWindow` 拖拽回归夹具 | 全仓 0 外部引用；`L6` 导入 `advisor-compact.css`。 | 随 `#237` 一并清理。 |
| 239 | `apps/web/tests/ui-lab/career-coach-live.config.ts` | 16 | `ACTIVE`（`package.json:15` `dev:isolated` + `#177` 单测引用） | 端口 `5193` 独立源完整 App 开发预览配置（复用真实本地服务） | 复用 `vite.config.ts` 并清晰隔离 origin，无显著缺陷。 | 保留为唯一标准隔离开发配置，建议更名为 `vite.isolated.config.ts` 迁出 `tests/ui-lab/`。 |
| 240 | `apps/web/tests/ui-lab/career-coach.config.ts` | 18 | `LEGACY_DUPLICATE / UNUSED`（仅 `docs/reports/career-coach-mvp-2026-10-29.md:109` 提及） | 端口 `5192` 职业教练 MVP 离线验收 Vite 配置 | 已被 `#245`/`#254` 迭代取代；独占 `output/career-coach-lab-cache`。 | 清理删除。 |
| 241 | `apps/web/tests/ui-lab/career-coach.html` | 1 | `LEGACY_DUPLICATE / UNUSED`（仅 2026-10-29 历史报告提及） | 职业教练 MVP 离线验收 HTML | 历史一次性验收页。 | 清理删除。 |
| 242 | `apps/web/tests/ui-lab/career-coach.tsx` | 74 | `LEGACY_DUPLICATE / UNUSED`（仅由 `#241` 引用） | 职业教练 MVP 假模型验收入口 | 与 `#247 career-growth.tsx` 高度重叠（均用假 `createCoachGenerator` 挂载 `CareerCoachWorkspace`）。 | 清理删除。 |
| 243 | `apps/web/tests/ui-lab/career-constellation.html` | 28 | `UNUSED`（全仓 0 外部引用） | Cesium 技能星图合成 GPU 验收 HTML | 0 引用孤儿文件，内联 15 行样式。 | 若需保留图形验收应接入 `package.json` script，否则归档清理。 |
| 244 | `apps/web/tests/ui-lab/career-constellation.tsx` | 45 | `UNUSED`（仅由 `#243` 引用） | 4 点合成数据挂载 `AtlasSkillConstellation` 测试 WebGL 与撤权 | 无明显逻辑缺陷，但全仓无任何脚本或测试运行它。 | 同 `#243`。 |
| 245 | `apps/web/tests/ui-lab/career-growth.config.ts` | 10 | `LEGACY_DUPLICATE / UNUSED`（全仓 0 引用） | 端口 `5203` 成长闭环验收 Vite 配置 | 全仓 0 引用，已被 `#254 growth-loop-live.config.ts` 取代。 | 清理删除。 |
| 246 | `apps/web/tests/ui-lab/career-growth.html` | 1 | `LEGACY_DUPLICATE / UNUSED`（仅 2026-11-01 历史报告提及） | 成长闭环验收 HTML | 历史一次性验收页。 | 清理删除。 |
| 247 | `apps/web/tests/ui-lab/career-growth.tsx` | 88 | `LEGACY_DUPLICATE / UNUSED`（仅由 `#246` 引用） | 挂载 `CareerCoachWorkspace` + `BetterMeAgentCenter` 的假模型验收页 | 与 `#242`、`#264` 重复构造假 `ChatGptClient` 与假 `createCoachGenerator`。 | 清理删除。 |
| 248 | `apps/web/tests/ui-lab/career-studio-live.config.ts` | 21 | `UNUSED`（全仓 0 引用） | 端口 `5273` 代理至 `5279` 的完整 App + Cesium 验收配置 | 全仓 0 引用（无对应脚本、测试或报告指向它）。 | 清理删除或并入统一隔离配置。 |
| 249 | `apps/web/tests/ui-lab/chatgpt-plan.config.ts` | 15 | `LEGACY_DUPLICATE / UNUSED`（仅 2026-11-01 报告提及，搭配 `#250`） | 端口 `5197` 代理至 `5207` 的 ChatGPT 套餐验收配置 | 已被 `#251 chatgpt-task-live.config.ts`（自启动内存 Host）全面取代。 | 整合至 `#251` 后删除。 |
| 250 | `apps/web/tests/ui-lab/chatgpt-plan.html` | 5 | `ACTIVE`（手工 QA：`apps/agent-host/tests/chatgpt-browser-host.ts:37` 引用） | ChatGPT 套餐验收 HTML（借用 `./project-understanding.tsx`） | `L4` 内联注入静态 token；无专属 `.tsx` 而是复用了 `project-understanding.tsx`。 | 若 `chatgpt-browser-host.ts` 退役则同步清理。 |
| 251 | `apps/web/tests/ui-lab/chatgpt-task-live.config.ts` | 69 | `ACTIVE`（5 个 `apps/desktop/tests/*-smoke.cjs` 消费） | 端口 `5299` 内嵌真实 `agent-host` + OAuth 夹具的隔离账号任务验收服务器 | **P1 磁盘临时目录泄漏**：`L22` `mkdtemp("betterme-account-browser-")` 创建临时目录，但 `L56` `vite.httpServer.once("close")` 仅关闭 `host` 与 `account`，**遗漏 `rm(directory, { recursive: true, force: true })`**（对比 `#254:37` 有清理）！ | 补齐 `rm(directory)` 清理；抽离通用内存 Host 插件供所有烟测复用。 |
| 252 | `apps/web/tests/ui-lab/chatgpt-task-live.html` | 1 | `ACTIVE`（5 个桌面冒烟测试 + `#251` 消费） | 端口 `5299` 隔离账号任务验收 HTML 壳 | 无显著缺陷。 | 保留为桌面冒烟夹具，迁至 `tests/smoke-fixtures/`。 |
| 253 | `apps/web/tests/ui-lab/chatgpt-task-live.tsx` | 68 | `ACTIVE`（由 `#252` 消费） | 10-pane 导航壳串联 `AgentWorkspace`/`AgentCompanion`/`CareerCoachWorkspace`/`AgentTaskLedger` 等 | 简洁清晰，有效支撑 5 条 Electron 冒烟测试。 | 迁至 `tests/smoke-fixtures/`。 |
| 254 | `apps/web/tests/ui-lab/growth-loop-live.config.ts` | 73 | `ACTIVE`（`growth-loop-smoke.cjs` + 3 个 `learning-*.config.ts` 复用 `growthLoopLab`） | 端口 `5316` 成长闭环真实 HTTP 隔离服务器工厂（支持时间推进与重启 Host） | 设计优秀：`L37` 正确清理临时目录，`L64` 已抽象为可复用工厂 `growthLoopLab`。 | 将工厂抽离为通用 `tests/smoke-fixtures/create-isolated-host-vite.ts`，统一取代 `#251` 等重复配置。 |
| 255 | `apps/web/tests/ui-lab/growth-loop-live.html` | 2 | `ACTIVE`（`growth-loop-smoke.cjs` + `#254` 消费） | 成长闭环冒烟验收 HTML | 无显著缺陷。 | 迁至 `tests/smoke-fixtures/`。 |
| 256 | `apps/web/tests/ui-lab/growth-loop-live.tsx` | 27 | `ACTIVE`（由 `#255` 消费） | 自动注册隔离用户并挂载 `GrowthJourneyWorkspace` | 简洁清晰；注意 `L25` 未包裹 `UiPreferencesProvider`（依赖默认值）。 | 迁至 `tests/smoke-fixtures/`。 |
| 257 | `apps/web/tests/ui-lab/native-tools.config.ts` | 8 | `UNUSED`（仅 2026-11-05 历史报告提及） | 端口 `5423` 原生工具授权与路由验收 Vite 配置 | 历史一次性配置，未接入脚本。 | 清理删除。 |
| 258 | `apps/web/tests/ui-lab/native-tools.html` | 1 | `UNUSED`（仅 2026-11-05 历史报告提及） | 原生工具授权合成验收 HTML | 历史一次性验收页。 | 清理删除。 |
| 259 | `apps/web/tests/ui-lab/native-tools.tsx` | 50 | `UNUSED`（仅由 `#258` 引用） | 独立渲染 `NativeToolConnections` 的内存验收页 | 与 `#234 agent-routing.tsx` 高度重复。 | 清理删除。 |
| 260 | `apps/web/tests/ui-lab/studio-agent-identity.html` | 1 | `UNUSED`（全仓 0 外部引用） | 工坊 Agent 联动验证 HTML 壳 | 全仓 0 外部引用（已被 `#222 studio-agent-identity.test.tsx` 自动化覆盖）。 | 清理删除。 |
| 261 | `apps/web/tests/ui-lab/studio-agent-identity.tsx` | 27 | `UNUSED`（仅由 `#260` 引用） | 渲染 `AutopilotStudioWorkspace` 与运行时下拉选择器夹具 | 0 外部引用孤儿文件；`L17-18` 覆写 `window.fetch`。 | 清理删除。 |
| 262 | `apps/web/tests/ui-lab/unified-agent.config.ts` | 10 | `UNUSED`（仅 2026-11-01 历史报告提及） | 端口 `5201` 统一 Agent 回归 Vite 配置 | 历史一次性配置，独占 `output/unified-agent-cache`。 | 清理删除。 |
| 263 | `apps/web/tests/ui-lab/unified-agent.html` | 1 | `UNUSED`（仅 2026-11-01 历史报告提及） | 统一 Agent 回归 HTML | 历史一次性验收页。 | 清理删除。 |
| 264 | `apps/web/tests/ui-lab/unified-agent.tsx` | 123 | `LEGACY_DUPLICATE / UNUSED`（仅由 `#263` 引用） | 同时挂载伴写/伴侣/成长/`BetterMeAgentCenter` 的假提供方回归页 | 123 行复杂假实现，仅服务于 2026-11-01 历史报告，与 `#253 chatgpt-task-live.tsx`（真实内存 Host）重叠。 | 清理删除。 |

---

## 全片区跨批次总览：面向开源通用桌面 Agent OS 的重构蓝图与 Top 缺陷榜（#1–#264 全量汇总）

### 1. 264 文件 / 73,472 行全景资产统计

| 批次 | 范围 | 文件数 | 总行数 | `>=600L` 巨石数 | 核心发现摘要 |
|---|---|---:|---:|---:|---|
| **Batch 1** | `#1–#17` 核心 Agent 工作台 & 侧栏 | 17 | 10,621 | 5 | `AgentWorkspace` (3081L) / `AgentCompanion` (1960L) 双核巨石；侧栏与顾问高度耦合并内嵌求职流 |
| **Batch 2** | `#18–#47` 可视化器、规划器、桌宠、ChatGPT 控件 | 30 | 11,378 | 6 | `ChatGptComposerMenu` (1990L) 含 P0 轮询竞态与创始人邮箱泄漏；`AgentPetLauncher` (1450L) 桌宠重度膨胀；`AgentPlannerWorkspace` (872L) 是最纯净的通用 OS 样板 |
| **Batch 3** | `#48–#62` Autopilot Studio & 沙箱编程工坊 | 15 | 9,120 | 2 | `autopilot-studio.css` (2547L) 约 55%（>1,400L）死 CSS；Node `#16`/`#19` P0 映射冲突；`SandboxCodingLab` 2 次切号失效 P0 |
| **Batch 4** | `#63–#93` Career / Studio / Trust / Evidence TSX | 31 | 4,845 | 2 | 5 套求职 Agent 入口与 5 套提案审批 UI 重叠；MCP 客户端 / 隐私防火墙 / 回放分叉 / 架构白板四大通用 OS 瑰宝被埋在 `Career*` 下 |
| **Batch 5** | `#94–#145` Continuity / Growth / Training & 42 CSS | 52 | 19,796 | 13 | 10 份重复复制 `.bm-*` 样式（>850L 重复）；`agent-guide.css` 37% 死样式+67 `!important`；`GrowthJourneyWorkspace` 2 次切号失效；`ContinuityHomeWorkspace` 空用户硬算 55 分 |
| **Batch 6** | `#146–#264` 85 单测 + 1 Fixture + 33 UI Lab | 119 | 17,712 | 8 | 5 个测试泄漏创始人真名/真履历/NDA 客户；29 个测试泄漏 `globalThis` 或 `registerHooks`；24 个 `ui-lab` 一次性历史遗留横跨 11 个端口 |
| **合计** | **`#1–#264`** | **264** | **73,472** | **36** | **全量 264/264 逐行审计完成，0 遗漏** |

> **36 个 `>=600 行` 巨石文件分布**：Top 5 为 `AgentWorkspace.tsx` (3,081L)、`autopilot-studio.css` (2,547L)、`AutopilotStudioWorkspace.tsx` (2,246L)、`continuity-home.css` (2,000L)、`ChatGptComposerMenu.tsx` (1,990L)，全部已在对应批次给出具体文件级拆分方案。

---

### 2. Top 20 P0 / P1 缺陷、隐私安全与架构冲突总榜（均附 1-based 精确 `path:line`）

| 优先级 | 类别 | 精确位置（`path:line`） | 根因与影响 |
|---|---|---|---|
| **P0** | 创始人隐私/NDA 泄漏 | `apps/web/src/components/ChatGptComposerMenu.tsx:328` | 生产代码硬编码创始人真实邮箱 `<USER_EMAIL>` 作为占位符。 |
| **P0** | 创始人隐私/NDA 泄漏 | `apps/web/src/components/agent-workspace/StrategyBriefingCanvas.tsx:266` | 生产代码硬编码创始人个人背景搜索串。 |
| **P0** | 创始人隐私/NDA 泄漏 | `apps/web/tests/evidence-grounded-workflow.test.tsx:22-55`、`boutique-outreach-advisor.test.ts:10,13,59-62`、`agent-p0-interaction.test.tsx:422-494`、`proactive-import-agent.test.tsx:74-114,222`、`autopilot-sandbox-upgrade.test.tsx:68,75` | 5 个测试文件暴露真名 `张海东/Haidong Zhang`、真 GitHub `nanfengovo`、真雇主 `中科新松/大界机器人`、精确时间段与真实半导体 NDA 客户 `SanDisk`/`NXP`。 |
| **P0** | 状态并发竞态 | `apps/web/src/components/ChatGptComposerMenu.tsx:677-712` | OAuth 登录轮询无 Abort/单飞保护，重复点击或卸载后旧轮询持续运行并覆盖新状态。 |
| **P0** | 业务不变量冲突 | `apps/web/src/components/autopilot/autopilot-pipeline-mappers.ts:66,78` vs `autopilot-stage-projector.ts:341,357` | Node `#16`（投递/Offer）与 `#19`（复盘/背调）阶段映射在两个投影器间互相矛盾，导致节点状态与遥测错配。 |
| **P0** | 多账号隔离断裂 | `apps/web/src/components/SandboxCodingLab.tsx:67-71`、`GrowthJourneyWorkspace.tsx:41-45` | 仅监听初始挂载租约并在单次变更后失效，**第 2 次切换账号（`A→B→C`）无法触发重新加载与状态清零**，导致串号风险。 |
| **P0** | 授权边界漏洞 | `apps/web/src/components/CareerPractice.tsx:42-47` | 导入外部 `.json` 练习代码时未重置 `consent`，旧执行授权静默覆盖不可信新代码。 |
| **P0** | 运行时兼容断裂 | `apps/web/src/components/CareerTaskPanel.tsx:113-135` | 自建 `useSelectedRuntime` 漏掉 `antigravity` / `native` 多账号模式，导致已配置的底座在此面板报“无可用模型”。 |
| **P0** | 安全 / XSS 风险 | `apps/web/src/components/AutopilotStudioWorkspace.tsx` (`href={activeJob.sourceUrl}`)、`CareerAnalysisPanel.tsx:141` (`href={ref.url}`) | 未限制 `http:/https:` 协议白名单即渲染外链，存在 `javascript:` 注入风险。 |
| **P0** | 虚假能力评分 | `apps/web/src/components/ContinuityHomeWorkspace.tsx:530-547` | 零数据的全新用户也会被算出合成的 `55/100` 准备度分，违背“未知即未知、无假分”核心原则。 |
| **P1** | 未确认状态写回 | `apps/web/src/components/SandboxedAppHost.tsx:155-170` | 沙箱微应用发来 `workspace/syncStarHud` 可未经人工确认直接打开并覆盖宿主 STAR HUD。 |
| **P1** | 状态丢失 / 卸载破坏 | `apps/web/src/components/CareerStudioWorkspace.tsx:243-245`、`CareerTrainingPanel.tsx:163`、`GrowthWorkspace.tsx:53-66` | 切页返回空 `<div hidden>` 销毁 9-Tab 白板/MCP 状态；`busy` 时卸载 `TrainingKitPanel` 毁草稿；`MutationObserver` 强行改写子输入破坏用户草稿。 |
| **P1** | 后台轮询与孤儿任务 | `apps/web/src/components/AgentCompanion.tsx:589-593,976-1003`、`CareerCapabilityTask.tsx:27`、`CareerCoachWorkspace.tsx:202` | 无条件 30s/1.8s 后台轮询、缺少 `sourceVerified`/try-catch、`CareerCoachWorkspace` 卸载未暂停 Host 任务。 |
| **P1** | 渲染性能与计时 Bug | `apps/web/src/components/agent-visualizer/AgentExecutionVisualizer.tsx:148-156`、`execution-state.ts:677-679`、`InterviewFollowUpSummary.tsx:14,20-24` | 10Hz 整树重渲染；`formatDuration` 四舍五入溢出成 `1m 60s`；非法日期引发永久 60s 定时器泄漏。 |
| **P1** | 逻辑与校验缺陷 | `apps/web/src/components/TrainingKitPanel.tsx:968-970`、`MockInterviewPanel.tsx:19,33,41`、`CareerAnalysisPanel.tsx:72,121,131` | 滑块单位硬编码为“天”；键序敏感 `JSON.stringify` 破坏回执比对；行号允许 `<1` 与非数字发送 `NaN`。 |
| **P1** | CSS 死代码与维护灾难 | `apps/web/src/components/autopilot-studio.css` (>1,400L 死 CSS)、`agent-guide.css` (37% 死 CSS + 67 `!important`)、`agent-top-bar-status.css:83`、`studio-workbench.css:667,689` | 大量失效样式、重复 `.bm-*`（10 份共 >850L）、减弱动效选择器打错目标（漏 `::after`）、依赖 Tailwind 编译后类名 `[class*="bg-[#27282f]"]`。 |
| **P1** | 隐式 CSS 断链与测试锁死 | `apps/web/src/components/RequirementEvidencePanel.tsx:1-11`、`apps/web/tests/agent-setup-ui-polish.test.tsx:24-25` | 面板未自导 `requirement-evidence.css`（依赖无关路径隐式加载），而单测反将该反模式正则锁死。 |
| **P1** | 虚假自信单测与测试泄漏 | `apps/web/tests/agent-workspace.test.tsx:1041-1052`、`chatgpt-task-live.config.ts:22,56` | `if` 条件吞没核心断言导致空过；冒烟测试服务器每次运行泄漏临时 OAuth 目录；29 个测试泄漏 `globalThis`/`registerHooks`。 |
| **P1** | 第三方版权 IP 风险 | `apps/web/src/components/AgentPetLauncher.tsx`、`apps/web/tests/chatgpt-ui.test.tsx:430-503` | 使用 `Pixar` 商标名与 `慢羊羊村长` 动画 IP，开源发布前需替换为原创设定并拆出可选扩展。 |

---

### 3. 面向开源通用桌面 Agent OS 的三层目标目录架构（解决扁平目录与领域耦合）

当前 `apps/web/src/components/` 将 **90+ 个无前缀约束的文件**扁平堆砌，且把通用 Agent OS 核心能力深埋在 `Career*` 目录下，建议按如下三层边界重构：

1. **Layer 1 · 通用桌面 Agent OS 内核 UI（`apps/web/src/agent-os/`，零求职耦合）**：
   - `shell/`：`AgentSidebar`、`AgentTopBarStatus`、`AgentBaseControls`、`BetterMeAgentCenter`（剥离硬编码 `CareerCapabilityTask` 改为扩展点槽位）。
   - `chat/`：精简后的通用 `AgentCompanion`、`AgentMarkdownRenderer`、`AgentReplyMeta`、`AgentVoiceInput`（合并 `InventoryVoice`）。
   - `planner/`：`AgentPlannerWorkspace`（现役最纯净的 OS 级样板）。
   - `tasks/`：`AgentTaskLedger` + 统一 `useAgentTaskRuntime`（彻底淘汰 `CareerTaskPanel` 私有重复实现）。
   - `visualizer/`：`AgentExecutionVisualizer`、`ReasoningTracePanel`、`ToolCallTimeline`、`execution-state.ts`（剥离 `PixelCrabCompanion` 为可插拔皮肤）。
   - `mcp/`：**从 `CareerTrustPanel.mcp.tsx` 提升**为顶层 `McpClientConsole.tsx`。
   - `privacy/`：**从 `CareerTrustPanel.privacy.tsx` + `CareerPrivacyLocalPanel.tsx` 提升**为 OS 隐私防火墙与本地向量检索网关。
   - `replay/`：**从 `CareerReplayFeedbackPanel.tsx` 提升**为通用执行检查点时间线/分叉与个人运行时规则侧写台。
   - `whiteboard/`：**从 `CareerArchitectureLab.tsx` 提升**为通用架构白板。
   - `sandbox/`：`SandboxedAppHost`、`SandboxCodingLab`、`MicroAppPermissionModal`（补齐 HUD 同步确认门禁与切号修复）。
   - `providers/chatgpt/`：拆分后的 `ChatGptComposerMenu` + `ChatGptAgentControls`（修轮询竞态与删邮箱泄漏）。
   - `styles/bm-primitives.css`：收口当前散布于 10 个 CSS 文件的 >850 行重复 `.bm-*` 基础控件类。

2. **Layer 2 · 可插拔垂直领域插件：求职与职业成长（`apps/web/src/plugins/career/`）**：
   - **收敛 5 套重叠工作台**：将 `AgentWorkspace` (3081L)、`AutopilotStudioWorkspace` (2246L)、`CareerStudioWorkspace`、`CareerCoachWorkspace`、`ContinuityHomeWorkspace` / `GrowthJourneyWorkspace` 明确边界并共享唯一的**提案审批流（Proposal Review Deck）**与**岗位上下文选择器**，移除重复外壳与 >1,400 行死 CSS。
   - 子域清晰分层：`advisor/`、`autopilot/`、`coach/`、`studio/`、`evidence/`、`interview/`、`training/`、`trust-capsule/`、`continuity/`。

3. **Layer 3 · 可选扩展与测试工程收敛**：
   - `apps/web/src/extensions/desktop-pet/`：将 `AgentPetLauncher` (1450L) + `agent-pet-launcher.css` (1312L) + `PixelCrabCompanion` 降级为可选懒加载扩展，彻底脱敏第三方 IP 名称。
   - `apps/web/tests/`：引入统一 `tests/helpers/dom-env.ts` 消除 35 份 Happy-DOM 复制粘贴与 29 处全局泄漏；拆分 8 个 `>=600L` 巨石测试；跨包集成测试迁至根级 `tests/integration/`；清理 24 个一次性历史 `ui-lab` 遗留文件与 1 个孤儿 fixture，仅保留基于 `growthLoopLab` 模式统一的冒烟测试工厂与 1 份 `vite.isolated.config.ts`。
