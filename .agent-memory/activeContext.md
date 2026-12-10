# Active Context

## 当前焦点

**2026-12-10 Agent Harness 持久恢复与外部边界**。官网搜索会话、验证停点与候选凭据写入岗位服务的私有 SQLite，按账号读取，有效期 1 小时。官网有可选的断网 Chromium 容器回退，仍由原传输层控制导航。A2A 支持经 Host 配置的外部 JD 委派与状态回读，Code Mode 暂存建议保留来源限制，项目回执分别记录输入共用前缀与供应方报告。真实容器、招聘站人工验证、外部 Agent 与缓存计费仍待环境验证。

**2026-12-10 Agent Harness 续跑与官网重查**。Web 和 Electron 共用的职业任务面板订阅 AG-UI，答复沿用任务版本、来源指纹和授权，断线后按持久任务重读。官网探索可在同一搜索范围内重查已阻塞的公开岗位，对受支持的同页静态 JSON 快照复用发布方与地区校验。A2A 的确定性 JD 解析可返回可重读的本账号任务回执。

**2026-12-10 Agent / Harness 实现首轮**。职业执行入口已启用重复与无进展熔断和两次语义修复上限，JD 录入可按明确标签零模型调用完成，官网与只读远程传输使用有界退避。接通现行授权内的混合检索、个人陈述双时间查询、逐调用批准的 QuickJS MCP 批处理、任务 AG-UI 观察和 A2A 单次 JD 解析。完整浏览器微代理、全局污点、缓存前缀和双向协议仍有缺口。

**Agent OS 跨任务记忆首条链路**。面试复盘签发可撤回的来源引用，训练核对原问和授权，简历写作按简历版本及原文哈希定位要确认的经历。当前试点覆盖职业工作室、训练工坊和岗位版简历写作。

**手机查岗四类记忆**。本轮条件和跨重启检查点、相似任务归档、用户确认的城市/薪资偏好，以及带版本的岗位核验已接入同一面板。iPhone 恢复需要人工确认原手机并回到职位列表。范围和验收见[查岗规划](../docs/planning/phone-collection-next.md)。

**2026-12-09 手机岗位核验首版**。已发现的岗位分为符合、待核验和已排除，可逐项核对来源和撤销人工排除。当前简历可以提供前后端技术栈的搜索偏好，只有符合原始目标的岗位进入名额。后续实机重点是搜索入口移动、详情返回和低相关推荐；同一 Host 内可收起后重开，跨 Host 重启恢复仍是设计项。Web 与本地签名桌面包均已更新。

**2026-12-09 Agent 任务与沙箱设计讨论**。提案见 [Agent Host、沙箱与 AG-UI](../docs/planning/agent-host-sandbox-ag-ui.md)。拟以后台手机查岗验证持久任务、证据回执、跨端接管和恢复，当前为设计阶段。

配套的 [Agent 可视化案例调研](../docs/research/agent-visualization-examples-2026-12-09.md) 整理了公开产品界面、演示和源码，可用于选择任务卡片、结果证据、接管及排错视图。

**2026-12-09 BOSS 详情页误判修复**。截图的 Apple Vision OCR 原先被识别为手机主屏幕，修复后识别为 BOSS 职位详情。导航回归覆盖启动时的旧画面、应用标题漏识别和返回列表后继续原搜索。已同步签名桌面包，并按用户确认重启 localhost Agent Host，开发网页来源握手通过。真机连续采集待复验。

**2026-12-09 手机按目标查岗**。城市选择使用现有下拉组件，采集按原岗位和城市核对，每轮独立审阅。Gemma 可根据已见卡片换搜索词。合成流程用本机 Gemma 从「.NET 全栈开发工程师」切换到「C# 全栈」，上海样本最终保留 1/40。已同步签名桌面包。现有 localhost Agent Host 进程继续运行，真机招聘站待验证。

**2026-12-09 手机后台操作**。收起岗位采集继续由 Agent Host 执行，收起镜像预览保留连接，后台状态条提供查看、停止和断开。iPhone 自动输入发往镜像进程。Web 与本机签名桌面包已验证并同步，真实 iPhone 的后台点击、滑动和中文输入待实机验证。

**2026-12-09 两轮运行时压测**。已验证镜像旋转、HUD 拖动、设备状态读和 120 秒长对话，并同步本地 macOS 应用。1,000 条历史下连续收到 28,800 个增量，流阶段长任务从 515 次降至 0。重度 CPU 降速时窗口还原仍可能超过 200 ms，短快照到期会重读设备，长流采样堆峰值升高。后续需对照真实设备和原始交互继续定位。复测入口与逐秒日志见 `output/perf-bench/runtime-stress-20261209/两轮优化与压测.md`。

**2026-12-09 简历性能快照复测**。标准模式下修复简历首屏两处位移、窗口拖动的布局开销、知识库样式预加载、手机发现重复枚举和后台轮询。已同步本机 macOS 应用。原会话 CLS 2.1063 的节点以及 264 ms 的具体按钮仍未知，下次可用新版 HUD 的控件、时间和同窗口位移记录继续定位。复测及复现入口见 `output/perf-bench/resume-20261209/复测报告.md`。

**2026-12-09 ChatGPT 直连推理等级端到端支持与模型选择器稳态定型**。打通 `@siwc/local`（OpenAI Responses `reasoning.effort`）、`@better-me/agent-contracts`、`@better-me/agent-host` 至前端 `ChatGptComposerMenu` / `ModelPickerProviderRail` 的完整推理等级通道，让 `ChatGPT 直连` 直接使用星云滑杆调节 `Low / Medium / High / Extra High`。同步锁定 `.bm-model-picker-popover` 为 `height: min(528px, var(--bm-picker-avail-h, ...))` 搭配 `flex: 1 1 0` 壳层、`.bm-thinking-card` 沉稳中性背景、定高 `.bm-right-model-summary`、4 列定格 `.bm-pill-labels-row` 及统一定高 `68px` 立绘缩略图，消除切页签/切模型/切档位跳变与整卡闪烁；经 `career-chatgpt-runtime.test.ts`、`antigravity-composer-picker.test.tsx` 与亮/暗双主题实机浏览器复验，页脚严丝合缝贴合容器底部且弹窗尺寸 `672×528` 零位移。

**2026-12-09 侧边栏 Agent 对话区深度 UI 细节打磨**。重构 `AgentCompanion` 顶部工具栏分组为窄栏双行网格（首行 `简历未共享` + `自动朗读 / 完整工作台`，次行 `会话 / + 新对话`，彻底消除 `完整工作台` 裁切）；重写长会话提示卡 `ContextLengthHintBar` 为高可读暖琥珀卡片（`280px` 窄侧栏下高度从 ~`230px` 降为 ~`106px`）；为 `AgentWorkflowStepper` 补充 4 段微进度条并优化激活态层级与边框降噪；压缩窄侧栏输入框次级图标为 `26×26` 幽灵圆按钮，扩大模型选择器宽度占比（`calc(100% - 92px)`）并精修禁用态发送按钮。经 `agent-companion-redesign.test.tsx`、多视口亮/暗双主题浏览器实测（含 280px 双行工具栏复验）验收通过。

**2026-12-09 Dynamic Island UI 样式与分屏/容器响应式适配**。移除桌面分屏与 `@container menubar` 中会导致跨侧栏裁切的 `position: fixed`，为 `.os-island-anchor` 增加展开态 `.is-expanded` 并使其在 `.os-menubar` 容器坐标系内居中适配 `min(544px, 100cqi)`（移动端 `<= 640px` 仍保留 `position: fixed` 全宽抽屉）；在 `.os-island-panel-inner` 引入 `container-name: island-panel` 容器查询（`<= 499px` 与 `<= 410px` 阶梯重排 KPI 2×2、堆叠热力图/sidecar 与参数化 `--island-hm-cell`），并打磨亮/暗双主题曜石玻璃边缘分离与三层卡片表面阶梯。经多视口与明暗主题浏览器实测及 `dynamic-island-redesign.test.tsx` 验收，零侧栏遮挡与零横向溢出。

**2026-12-08 Agent 系统置顶与右键**。Electron 可使用独立透明悬浮窗，点击打开 Agent 后继续显示。右键可以选角色、缩放归位、显示名称和动效、切换置顶或隐藏，macOS 原生菜单也支持鼠标穿透。验证见 `output/playwright/agent-companion/`。

**2026-12-08 悬浮 Agent 立绘**。工作区支持拖动、按当前身份记住位置与大小、滚轮和双指缩放，以及键盘归位。17 套立绘的待机后发与尾部使用原稿独立图层。手势与渲染验收在 `output/playwright/agent-stage/`。

**2026-12-08 窄窗口 HUD 与当前服务健康**。822×1115 岗位地图消除筛选按钮、历史恢复卡、外企视角工具栏加载造成的位移。HUD 固定诊断区域并展示 CLS 节点、启动与交互分段、长帧来源及慢请求。顶部状态只计当前服务健康，模型调用失败留在历史明细。实测与界面验收见 `output/perf-bench/atlas-hud-comments-20261208/复测报告.md`。

**2026-12-08 AgentSpeed 原画**。本机角色默认使用 AgentSpeed v3 发布包的 17 套立绘，跟随已确认的 Agent 通道与模型。角色面板支持预览 11 种姿势，Codex 3D 由用户手动选用。本机立绘和按角色的画师署名在 `output/agent-speed/pack`，获取脚本在 `scripts/prepare-agent-speed-art.py`。

**2026-12-08 Agent 角色扩展与 3D 模型**。目录中的 18 个角色统一以 Agent 名称显示。Codex 具备可旋转、可摆姿势和按任务阶段播放动作的 GLB。角色面板支持按 BetterMe 身份与 Agent 保存自包含的本机 GLB 并切回立绘。

**2026-12-08 Atlas 大索引追测**。在 12,000 岗位真实 SQLite 上确认 MapLibre 重复尺寸/投影计算、地图参考批缓存抖动与备用读取线程的额外全库预热。岗位浏览游标和快照现在以同一读事务捕获，后台补全持续写入时已复测。稳定库冷查询/冷浏览延迟尚无一致改善，本机对照见 `output/perf-bench/atlas-followup-20261208.md`。

**2026-12-08 桌面角色跟随 Agent**。悬浮宠物、底部 Dock 和 Agent 工作区共用运行身份。空闲显示当前选择，执行中显示当前工作区最近启动且仍有确认回执的任务绑定。角色默认自动，可在悬浮角色面板或系统设置外观中固定原创角色及原有萌宠。

**2026-12-08 岗位地图与性能 HUD**。HUD 在身份门控内渲染为工作台布局的兄弟节点，避免每次指标更新触发 Atlas 全树样式重算。地图连接、后台补全和断点通知放在面板内；岗位查询首批卡片与分页一起绘制。前后对照使用隔离 Chromium、合成岗位和真实 SQLite，实测结果见本日 progress。

**2026-12-07 Era-IV Priorities 1–3（Phase 0 安全合规与深模块化 + Wave 5 外壳/解耦/R-01–R-08 前沿引擎 + 4 份正式 ADR + `BetterMe.app` 原子同步）全面收口验收通过**：

1. **Priority 1 · 开源合规、隐私清洗与安全止血**：
   - 补齐根仓 `LICENSE`（Apache-2.0）、`NOTICE`、`CONTRIBUTING.md`、`SECURITY.md`，抽离 `CredentialEncryption` 至 `@better-me/agent-contracts`，将非商业 `@siwc/*` 隔离至 `extensions/siwc-{local,react}` 并在 `Dockerfile` 默认 `INCLUDE_NONCOMMERCIAL_SIWC=0` 剔除；按需动态加载 `ResumeThemeStyles` 并默认排除 `CC BY-NC-SA 4.0`（`jsonresume-rickosborne`）；在 `evals/resume-quality/gold/{sources,extract}.mjs` 落地加盐 SHA-256 PII 守卫并执行 `scripts/check-memory.mjs`。
   - 加固多租户 `ownerId` 隔离、`HostHardwareLeaseManager` 物理硬件互斥、`PhoneMirrorPermit` 与预编译稳定 `canonicalBin` `iphone-mirror-helper`、`bwrap` 最小只读挂载 + `--unshare-net`、SSRF/DNS-rebinding 固定 IP 抓取与 `visionModel.consent` / `local_only` 隐私墙。
2. **Priority 2 · 壳层重构、CSS 分层与跨端解耦（Wave 5）**：
   - `apps/web/src/App.tsx` 收敛至 `409L`，拆出 `apps/web/src/app-shell/`（`useAppCareerOrchestration.ts` `513L`、`useAppNavigationAndShortcuts.ts` `506L`、`AppWorkspaceStage.tsx` `364L`、`AppStatusFooter.tsx` `227L`、`KeepAliveSlot.tsx` `94L`、`StudioBootShell.tsx` `178L`），统一共享 `GrowthJourneyWorkspace` `KeepAliveSlot` 与规范 `workspaceKey = doc.documentId ?? "default"`；落地 `desktop-app-registry.ts`、有界窗口栈 `[30, 65]` + iPhone 镜像 `66`、`index.css` `@layer reset, tokens, primitives, shell, plugin, overrides;` 与 `workspace-theme.css` 暗黑桥接。
   - 清除 `apps/web/src` 对 `job-service/src` 的逆向私有导入（`0` 处），将共享契约沉淀至 `@better-me/opportunities`；升级全球化 `LocalizedStringSchema`（支持英文优先 `{ en }` 规范化并兼容 `DraftDocumentSchema` `ZodPipe`）与开放 `TaskKindPluginRegistry`（13 个受保护内置任务 + 可扩展领域插件）。
3. **Priority 3 · 前沿引擎 `R-01`–`R-08` 与正式 ADR 体系**：
   - 落地 `R-01` XY-Cut++ 多栏 PDF 切分、`R-02` `SqliteHybridVectorStore`（FTS5 + int8 向量 Weighted RRF `k=60` + `bilingual-tfidf-v3`）、`R-03` 无损指针折叠 `compileMultiTurnTaskContext`（撤权即清）、`R-04` *Claimify* / *FullCite* UTF-16 锚点与跨经历错引检测、`R-05` MCP SHA-256 防篡改钉扎 / BM25 懒检索 / *CaMeL* 污点外发阻断、`R-06` 守隐私 3 层 Pareto 级联路由、`R-07` 租约围栏 `cua-driver` + `phone-use` 反射 FSM、`R-08` `pass^k` 与 Rogan–Gladen 裁判无偏校准。
   - 新建 4 份正式架构决策记录 `docs/adr/0001..0004-*.md`（`38L`/`37L`/`39L`/`32L`，均 `< 150L`）。
4. **验证与 `BetterMe.app` 双端原子同步**：
   - Wave 5 异构验收全门禁通过：`pnpm perf:guard`（0 违规 / 1,506 文件）、`pnpm typecheck`（18/18）、`pnpm lint`（0 告警）、`pnpm test:resume-quality`（98/98）、`pnpm test:desktop`（45/45）、`pnpm test:unit`（6,311 pass / 0 fail / 20 skipped）、`pnpm perf:ci`（15/15 预算全过，0 环形分块）。
   - `pnpm desktop:build && pnpm desktop:dist -- --dir && pnpm desktop:smoke` 通过（`version: "1.5.0"`, `rendererMounted: true`, `recruitmentReady: true`, `code: 0`）；原子同步至 `../BetterMe.app`（`app.asar` SHA-256 `113b1c03cb4c45e6b07105baba0328f51c6878f8611a46b0c8a8259477a78360` 双端一致，`codesign --verify --deep --strict --verbose=2` 通过，仅保留最新备份 `output/.app-backups/era4-closure-20261207/BetterMe.app`）及 `pnpm memory:check` 通过。

- **卡点**：本机 Docker Desktop 返回 503。外部 A2A 端点、真实招聘站和供应方缓存计费尚无现场验证。
- **下一步**：用真实环境验证受限浏览器和委派互通，继续覆盖其他任务的人工接管与来源追踪。
- **必读附加**：无
