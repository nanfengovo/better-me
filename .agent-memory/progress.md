# Progress

## 法医级简历交叉取证 Agent 升级与全链路深度性能/UI 工艺打磨 · 2026-12-14

- [x] PDF 文字层物理预检与双语/学历一致性审计：在 `FactBase.importSource` 持久化 `pdfAtsPreflight`（`vector_outlined` 0 字符转曲告警、`scanned_image`、`clickableLinkCount`）；新增 `apps/web/src/lib/resume-forensic-audit.ts`，零 Token 检测中英百分比指标冲突、学信网 `Junior College` / 专业后缀截断风险与重复标点。
- [x] 本机仓库交叉取证 Harvester v2 与授权补入闭环：升级 `apps/agent-host/src/local-repo-harvester/service.ts`（深度 3 发现、`languageBreakdown`、`gitActivity` 最新提交与未提交改动、`testEvidence` 测试数与仿真 `P95` 边界、8 类工程机制分类且零源码/密钥外泄）；打通 `crossAuditResumeAgainstRepos`（遗漏高价值项目、技术栈/时间线漂移、低估机制、三方向推荐排序）、受 `harvestedProjects` 授权门控的 `resume_refactor_plan.modules[].newAddition`，以及异步拆包的 `forensic-deliverables.ts` 四件套交付导出（诊断报告 `.md` + 源码证据与面试手册 `.md` + 中/英 ATS 文字层自检可编辑一页 A4 `.html`）。
- [x] 运行时深度性能优化：新增 `fast-composer-budget.ts` 增量 $O(1)$ 上下文预算估算器（1000 轮 40 次输入 `330.44 ms → 0.10 ms`）；优化 `useWorkspaceRecovery.ts` 字段级增量 Zod 校验与 `WeakMap` 重集合 JSON 片段缓存；完成 `AgentCompanion` / `AgentCompanionThread` / `CompanionMessageItem` 引用稳定化与 `React.memo` 隔离（500 条历史输入 P50 `18.739 ms → 6.660 ms`）；为 `AgentMarkdownRenderer.tsx` 增加围栏感知空行前缀流式块缓存；为 `agent-companion-bridge.ts` 与 `apps/desktop/src/main/agent-companion-window.ts` 增加双端 IPC 快照去重（200 拍 IPC 调用 `202 → 21`）；为 `DynamicIsland.tsx` 增加页面隐藏态定时器休眠。
- [x] 设计系统、动效曲线与 2× Retina 双主题实机巡检修复：清除 `agent-guide.css`、`live-run-strip.css`、`clarification-bundle.css`、`ClaimKindSelector.tsx`、`TagListEditor.tsx`、`interactive-portfolio-export.ts` 中的 `transition: all`、`scale(0)` 入场与悬浮缩放抖动，增补历史消息 `content-visibility: auto`；在亮/暗双主题浏览器实测中定位并根因修复 `ClaimKindSelector` 下拉弹层跨卡片遮挡（`createPortal` 挂载至 `document.body`）、右侧 Agent 栏展开时顶栏 `简历工作室` 与菜单重叠（`@container menubar` 防碰撞阈值校准）及 `我的简历` 切换器压缩为 `"我..."`（`min-width: 108px` + 弹性换行），同时修复 `AgentPetLauncher` 角色切换与活跃运行态下的姿态优先级边界。
- [x] 全门禁验证与双端同步：新增 `resume-forensic-upgrade.test.ts` 与 `perf-runtime-optimizations.test.tsx`，全仓 `typecheck`、ESLint（`--max-warnings 0`）、`pnpm perf:guard`（0 违规 / 1,846 文件）、15/15 性能门禁、Web/Host/Desktop 回归单测及 `../BetterMe.app` 原子同步与双端冒烟全部通过。

## 灵动岛 QuotaView 1.0 + Agent Speed 实时测速与双端同步 · 2026-12-13

- [x] 共享契约与主机系统遥测：扩展 `packages/agent-contracts` 的 `SpeedTitleThemeSchema`、4 套双语速度称号主题（`vehicle / cosmos / cultivation / rank`）、11 姿态驱动函数 `resolveCompanionPose`、综合性能分 `computeCompanionPerfScore` 及 CPU/内存字段；`apps/agent-host/src/host/companion-network.ts` 在现有按需 `/api/v1/agent/companion/network` 端点增补多核 CPU 使用率与 macOS `vm_stat` 内存统计（兼容活动监视器口径，零后台空转）。
- [x] 灵动岛总览/详情分流与 Agent Speed 可视化：新增 `dynamic-island-overview-analytics.ts`、`DynamicIsland-live-strip.tsx`、`DynamicIsland-tasks-panel.tsx`、`DynamicIsland-history-panel.tsx` 与 `dynamic-island-qv-speed.css`；实现多 Agent 环形图卡片网格（含翡翠「主力」徽标与点击下钻）、4 时间窗 Token 总览、按来源占比色条、单 Agent 非对称详情页（配额/引擎档案卡/3 段成本估算/全宽热力图）、顶栏 `任务` 活跃会话板、30 格热力光谱 LED 测速表 + 主机 CPU/内存微图，以及多源堆叠每日历史图 + RFC-4180 UTF-8 BOM CSV 导出。
- [x] Web + Electron 悬浮伴侣双端同步：将 `agentCompanionSpeedTheme` 与 `agentCompanionIdleHide` 写入 `ui-preferences.tsx` 并同步至 `agent-companion-bridge.ts`、`agent-companion-contract.ts`、`agent-companion-window.ts`、`agent-companion-document.ts` 与 `preload/agent-companion.ts`；支持 11 个发布态 AI 角色姿态自动切换、热力光谱速度环、原生/网页右键菜单速度称号与 60s 闲置自动隐藏。
- [x] 全链路两轮深度代码精审与视觉巡检（累计修复 30 项深层缺陷）：统一历史来源归一化与零调用日占比条点击下钻、总览圆环与占比条共用 Hamilton 100% 整数配平、未定价通道零污染已定价花费及 CSV 诚实空白与公式注入防护、CLI 服务检查器多模型聚合与云端 API 隔离、任务徽标去重与 1s 秒表跳动、`agentPetTelemetry` 对 Antigravity 推理档位/默认无模型 CLI/消歧尾缀/对称本地云端隔离与首轮 CLI 零误报计费匹配、Web 11 姿态定时器防取消与 Electron 60s 闲置隐藏（含悬停防消失与切模型唤醒）、`system-status-client` / `statusBadge` 前向兼容防崩溃，以及生产 `.os-menubar button:not(.os-island *)` 样式隔离与灵动岛展开态 `z-index` 防遮挡；通过 69 项 Web 单测、3 项 Host 单测、77 项 `pnpm test:desktop`、四包 `typecheck`、ESLint（`--max-warnings 0`）、`pnpm perf:guard`（0 违规 / 1,843 文件）、6 组 2× Retina 浏览器实测，以及候选与安装版 `../BetterMe.app` 原子同步（`app.asar` SHA-256 `124804972982d1db981a3e0096b4f8d43ec4cd66b3b5a7e2f78dd4b662130dd6`）与双端隔离冒烟测试。

## 3D 多 Agent 工位全局入口与记忆星云 V2（四臂 RRF · 连回原文 · 5KB 前缀） · 2026-12-13

- [x] 打通 `3D 工位 · 本地圆桌` 与 `记忆星云` 全局直达路径：新增 `CoveLauncher` 与 `MemoryNebulaLauncher`，支持 `RunBrowser` 无既有任务时直接展开宽屏 2–6 席 `CoveRoundtable`；接入系统顶部菜单栏、`AgentSidebar` 顶栏、`AgentCompanionHeader`、输入框快捷胶囊、`AgentTaskNavigation`、`RunIndex` 双卡枢纽、`KnowledgeHubWorkspace`、`BetterMeAgentCenter`（统一挂载 V6/V8 四类记忆面板）及 `⌘K` 命令面板。
- [x] 升级 `memory-model.ts`、`MemoryNetworkPage.tsx` 与 `memory-network.css`：实现零依赖纯本地四臂并行召回（`LEX / ACT / GRAPH / PROFILE`）+ `RRF (1/(60+rank))` 融合、三种融合策略切换、四臂百分比命中归因、代码行号/改稿前后原文溯源（`MemoryOrigin` + `<mark>` 词元高亮 + 边成因说明 + 一键跳转源任务工作流）、0 Token 健康诊断悬浮卡、5,000 B 前缀预算装配条与只读 13 节点示例沙盒。
- [x] 浏览器亮/暗双主题实测并顺手修复全屏遮罩层级（`z-index: 1450`）、右侧召回卡片长标题/文件名横向溢出、健康诊断展开挤压星云画布及多节点标签重叠；扩充 `memory-network-model.test.ts` 并通过 40 项定向回归、ESLint（`--max-warnings 0`）、`pnpm perf:guard` 及 `BetterMe.app` 双端打包冒烟同步。

## Agent 透视 DSH 工作流画布与透明化收口 · 2026-12-13

- [x] 重写 `apps/web/src/components/agent-inspector/workflow-graph.ts`、`WorkflowCanvas.tsx`、`workflow-canvas.css` 并接入 `WorkflowView.tsx`：支持 `Entry / Subagent / Condition / Lead` 四类多字段结构化卡片、生命周期事件折叠、历史无 `trace.digest` 会话自动回填、并发工具与分字段改写 `in ×N` 扇出汇聚、受控回环顶部反馈轨 `↺ ×N`、缩略图、零 Token `复盘` 面板与 `检查点与回退` 模式切换。
- [x] 浏览器亮/暗双主题、横/竖排及透视抽屉巡检并自动修复 6 项细节：单调回执序号防顺序步骤误判并发、回环反馈轨绑定实际失败门禁、窄侧栏初始可读缩放（`>= 62%`）与 `适应画布` 全图鸟瞰分离、竖排双向居中、仅捏合/修饰键滚轮缩放避免抢占抽屉纵向滚动、自由对话 `awaiting_answer` 轮末完成态展示。
- [x] 新增 `apps/web/tests/agent-workflow-graph.test.ts`，连同 `agent-trace-layout`、`agent-transparency-models`、`memory-network-model`、`agent-cove`、`career-task-panel`（共 102 项用例）、ESLint（`--max-warnings 0`）、`pnpm perf:guard`（0 违规）及 `pnpm desktop:build`（9/9）全部通过，并同步刷新 `../BetterMe.app`。

## 自由调查与长期能力复测 · 2026-12-13

- [x] 本机真实模型原题四次，前两次中断，重验试验和恢复默认核验后各交付一次。换题发现语义错引和遗漏。定向回归 53/53。见[本机验证记录](../output/investigation-1213-ixll6J/report.md)。
- [x] 隔离内核共 153 条记录，四次重开无自动重放，另测逻辑时间推进 72 小时。复现纠正跨路径未传递、返工指标误判及固定样例过拟合。
- [ ] 按新增证据和交付正确性复验，区分本机核验超时与配置问题。尚未验证多日真实负载、自动委派和方法自动迁移。

## 全量架构性能审查与打开/切换卡顿修复 · 2026-12-13

- [x] 建立 36 项帧级打开/切换基准探针并完成根因修复：替换根祖先 `:has(...)` 动态伪类为 O(1) `data-*` 属性、卸载非活跃重型子树（全量巡检后驻留 DOM 降至 `2,472` 节点，最大工作区切换 `TBT 68 ms`）、改为纯 GPU `transform` 侧栏过渡、优化神灯截图点击耗时（`-60%`）、渐进唤醒 `Atlas` / `Autopilot` 并消除过期盯盘 `403` 重复轮询。
- [x] 完成后端与桌面性能加固：Electron `dist/main/index.cjs` 从 `986 KB` 降至 `165.2 KB`；`job-service` 落地紧凑行级摘要 `RowCache`、`advanceRead` 增量通道、开发态子进程退出等待与残留锁清理；`agent-host` 落地 `/tasks` 作用域索引下推、授权证据混合检索 16 槽位 LRU + `json_each` 批量读取、能力失效断开被动镜像流与 `8 MiB` 无损帧硬背压保护。
- [x] 全门禁与双端同步通过：`pnpm perf:guard`（`0` 违规 / `1,836` 文件）、`pnpm lint`（`0` 告警）、`pnpm build`（11/11）、`pnpm typecheck`（18/18）、`pnpm perf:ci`（15/15）、实库浏览器门禁（30/30）、桌面与单元回归 `1,129/1,129` 通过；`BetterMe.app` 候选与安装版隔离冒烟通过（`app.asar` SHA-256 `9100e12d7949c3f5ad0f631b38696b807454c5b7b53fba7cde90c3df2ffa6a8a`），侧边浏览器遍历全工作区实测通过。见[性能门禁回执](../output/perf-bench/latest.md)。
- [ ] 后续可为 `chatgpt/models` 与 `understanding/capabilities` 增加磁盘热缓存，缩短冷启动后台模型探测慢请求告警。

## Agent Cove V2 / V3 · 2026-12-12

- [x] 同组交接实时投影、本地圆桌、多角色走动与共屏。已核验本机 Gemma 上下文传递，独立身份测试与 4,650 组路径记录见[验证与使用](../output/cove-v3/README.md)。
- [ ] 后续评估按根任务增量同步和更深入的交付检查。

## Agent Cove · 3D 工位 · 2026-12-12

- [x] 独立 GitHub 示例与 Pages 上线，私有 Agent OS 读取脱敏执行记录。Web、安装版、13 项回归、类型、Lint 和性能守卫通过。见[验证记录](../output/cove-v1/README.md)。

## 七轮设计与调查实验 · 2026-12-12

- [x] 94 项相关用例通过，双端与正式安装版已核对。四题均追到关键行，完整通过 0/4。已阻断失败工具后猜测计算值。详见[安装与回归](../output/investigation-v2/实测复盘.md)。

- [x] 记录 Q1–55 的取舍和分阶段放行条件。自由调查支持综合后继续查、多源归因、重验、显式授权的临时隔离计算和同轮复用。见[工程记录](../docs/planning/agent-investigation-lab-2026-12-12/phase-two.md)。
- [x] 用原题和真实本机模型取得回执，保留失败。另完成合成场景多目标评测、个人更正与方法试验、三执行者隔离协作的手动对照。未开启长期观察。
- [ ] 真实原生委托、恢复与成本对账。用未见题复核语义正确性，检验真实新增价值后再启用长期能力。

## 桌面备份 · 2026-12-12

- [x] 完成签名构建去重与五版保留，正式版和数据库备份校验通过。见[保留规则](../docs/planning/desktop-backup-retention.md)。

## Agent OS 第三轮 · 2026-12-12

- [x] 最终全仓类型 18/18、Lint 和性能守卫通过。拦截旧运行时的中间包，核对并行分发的最新版与已安装 BetterMe.app，974 个 Web 资源、7 个桌面文件、519 个共享源文件比对一致，候选与安装后临时配置冒烟通过。见[报告](../output/reviews/agent-os-third-20261212/report.md)。

- [x] 复核并行更新的计算授权、引用和评测代码。在计算失败时阻止模型交付猜测数字，建议中的可见编号校验绑定该条出处，单目录和多目录分开验证。最新 50 项通过，第三轮全仓 4 项异常均已单独通过，保留首跑和耗时记录。
- [ ] 继续观测独立账号冷查询、分线程计时极值与高负载身份启动耗时。镜像权限仍需真机验证。

- [x] 新增并行调查与桌面备份复核，加入跨提交增量收敛测试，补齐调查恢复预算、方法试验输入凭证、评测地址、过长检索与文档备份保护。仅在临时目录复现，未操作业务库。

- [x] 独立账号增量、并发读取缓存、流式导出和 Web 首载优化。Web 与 Electron 同时读写 15,000 条合成岗位并切换身份，两端均收敛。使用一次性配置验证真实 Microsoft Edge 159 可见 DOM，通过 8 项含父用例。
- [x] 用官方 A2A、MCP 客户端和 A2UI 处理器验证互通。修复旧回执进入后续提示词、本机调查重新校验、结论来源约束及空白证据边界。

## 自由对话调查 · 2026-12-12

- [x] 目录选择、同轮只读工具、版本复核与引用，合成非简历场景和本机模型 A/B、换名、局部编辑对照。见[结果](../docs/planning/agent-investigation-lab-2026-12-12/phase-one.md)。
- [ ] 提升条件理解、跨来源补查和个人归属校验，保留反例。

## Agent OS 第二轮修复与验证 · 2026-12-12

- [x] 15,000 条岗位按同一种子库回环 HTTP 交替比较两种账号。验证冻结行复用、同修订变化、账号隔离与分页。简历任务面板降至 275 行，登录脚本 29 → 7。A2UI 1.0 双向任务交互与 18 种基础组件在 Chrome、Electron 均通过。[本轮验收](../output/reviews/agent-os-next-20261212/report.md)
- [x] 6,994 项全量单测，6,974 通过、0 失败、20 默认跳过。另跑规模 9 项、真实工具链和模型 10 项均通过。原缺陷 17 组复查、类型、Lint、性能门禁、生产构建、候选包和安装后冒烟均通过。仅用合成与隔离测试数据，旧包按[备份位置](../output/reviews/agent-os-next-20261212/backup-path.txt)保留。
- [x] 已在第三轮用微软签名 Edge 的独立临时副本补测。真机镜像与系统授权见下项。

## 通用调查与个人记录 · 2026-12-12

- [x] [设计与实验](../docs/planning/betterme-general-personal-agent-2026-12-12.md)完成。授权取证隔离对照六项通过，四组原型场景按两种宽度走查，现有四组基础模块回归 67 项通过。未修改应用运行时。
- [ ] 由原对话自主提出疑点并恢复同一目标，验证撤权、停止、预算和合并幂等。用未见过的合成材料执行同模型工具对照与等信息盲评。

## Agent OS 分支审查 · 2026-12-12

- [x] 生成本地文件、方法和依赖清单，复跑 17 组合成场景及契约导入实验。见 [审查与复现记录](../output/reviews/agent-os-20261212/checks.md)。未操作真实模型、手机和业务资料。
- [x] 先修 10 组 P1，再覆盖 15 组 P2 与 1 组 P3。复核撤回、停止、恢复、跨窗口保护、模型上下文、检索、记忆、协议、岗位回执和投递版本，复跑 17 组与 13 个契约入口。18 页带技能用例从 35 次降至 19 次模型调用，Trace 与核算一致。
- [x] 修复工作流图类型错误及旧夹具。简历质量 102 项和桌面 70 项通过。Web 和 Electron 隔离检查了聊天、授权、重复提交、撤回与合成采集通知，未使用真实简历、岗位或设备。二次复核独立抽出任务授权和指令，并修复刷新请求乱序和卸载后的状态写入。
- [x] 最新全仓单次复跑 6,933 项，6,913 通过，0 失败，20 跳过。其中 9 项合成岗位性能评测另跑全部通过。全仓类型 18/18，最后的 Web 调整再次通过 Web 类型、Lint、性能门禁、双端联调与构建。897 个 Web 文件、7 个桌面运行文件与本机应用一致，候选与安装后隔离启动通过。旧包在 `output/.app-backups/agent-os-fixes-20261212.042n8ftp/BetterMe.app`。见[修复及回归报告](../output/reviews/agent-os-fixes-20261212/report.md)。
- [ ] 主应用本机签名身份变更，镜像助手身份兼容。按需在用户正常启动后复核真实手机权限。本轮已补跑 10 项，Edge 已在第三轮补测。

## 个人技能图授权修复 · 2026-12-12

- [x] 复现策划器预期澄清卡却拒收简历授权卡的失败。伴写和顾问共用明确的技能图识别规则。Host 缺授权时直接返回授权请求，简历没有可引用经历时提示补资料。
- [x] 截图用语经真实本机 Gemma 和合成简历贯穿同一任务。授权前 0 次调用，授权后 3 次生成带三条来源的三轴图，未触发重试。
- [x] AG-UI 进度只发送度量，授权任务详情仍可读取完整摘要。Host 51 项、Web 43 项、桌面 65 项及相关 lint 和性能检查通过。
- [x] 网页已切换到新 Host，桌面已通过构建、签名与临时资料启动检查并原位更新。旧包保留于 `output/.app-backups/skill-chart-authorize.exjcdzee/BetterMe.app`。
- [ ] 全仓类型检查 17/18 项。Web 检查在另行编辑的 `workflow-graph.ts:189` 发现类型错误。真实账号资料、云模型及新签名的镜像权限未参与本轮验收。

## 自由对话复核循环修复 · 2026-12-12

- [x] 本机 Web 开发 Host 上卡住的自由对话已中断。前端、岗位服务和归档记录均保留。
- [x] 技能图复核接入可渲染图表及来源关系。连续缺项时停止，跨 Host 重启和原地重试共用同一轮上限。
- [x] 执行透视显示当前问题和正在执行数量，支持暂停。认证 HTTP 回归确认暂停后可在原任务发送新消息并保留已提交输入。合成图表用三次模型调用交付。
- [x] 相关 Host 60 项、Web 47 项和桌面 65 项通过。Web 已加载修复，桌面构建、签名验证及隔离启动通过。旧包保留于 `output/.app-backups/chat-delivery-stop.s3k8utm9/BetterMe.app`。
- [ ] AG-UI 的仅传度量回归已在个人技能图授权修复中通过。真账号模型和新包的 iPhone 镜像权限待单独核对。

## Agent 透明化 V1 · 2026-12-12

- [x] Host：`trace.digest / memory / compaction` 契约与确定性生成（`kernel/trace-digest.ts`），接入 `recordAgentTrace` 与 `recordCareerCheckpoint`
- [x] 旧测试的「轨迹不含个人内容」断言收窄为遥测字段，并新增摘要不含密钥与指纹的断言
- [x] 透视面板：节点内容摘要、逐字 diff、记忆唤起卡、压缩卡、KPI（令牌 / 失败 / 最慢 / 等待阴影）
- [x] 对话执行条、逐句核对格子、计划卡与低风险自动开始（可关闭）
- [x] 尝试时间轴与回退预览、token 化上下文窗口、请求时间线
- [x] 记忆网络独立页（强度衰减、时间滑杆、唤起轨迹、固定）
- [x] 桌面端同步：`pnpm desktop:build` 并刷新 BetterMe.app
- [ ] 记忆固定写入 Host；强度函数接入技能暂缓与练习毕业的真实规则
- [ ] AG-UI 标准事件适配层（RUN_* / TOOL_CALL_* / STATE_DELTA）
- [ ] 时序图视图（多生命线）

## 自由对话小窗口调研 · 2026-12-11

- [x] 核对中断阶段、Gemma 离线分词和窗口来源。中英文合成材料均可在两批内覆盖 38 条原句，Host 预算与授权回归 8 项通过。[测量与建议](../docs/research/betterme-local-context-2026-12-11.md)
- [x] V9.8 单份授权材料、Gemma 词表、按预算分批和中断恢复。V9.9 原句目录、按需取证与历史折叠。V10.0 自动窗口、串行队列、首条预览与耗时回执。实测 4K/8K/12K/16K 冷热共八次，均覆盖 38 条；Host 111 项、Web 51 项、11 包类型检查及桌面安装前后启动通过。[复测记录](../docs/planning/betterme-local-resume-v98-v100-acceptance-2026-12-11.md)

## V9.4.1–V9.7 求职迭代 · 2026-12-11

- [x] 审阅已知校验错误可以原地修改或取消，未知回执仍需回读。手改多句和逐条引文核对通过定向测试。
- [x] 投递归属、补录、同轮改期及提前写笔记 8 项隔离模拟通过。[时间线实测](../output/playwright/v942-interview-timeline/domain/after.json)
- [x] 本机 E2B 实际跑完双语准备、逐句审阅、下载回读、直接投递登记与补录、邀约改期、离线记题、首答和换题复测。Web 137、Host 93、核心 13 项通过。主应用身份变化，隔离进程录屏和辅助功能均已授权。已备份旧包并通过安装后启动。[V9.7 验收](../docs/planning/betterme-job-journey-v97-acceptance-2026-12-11.md)
- [ ] 在全新留出岗位验证实质改写率及各负载分布。当前短句重复集 56/60 有候选，按保守口径 21/60 实质改善。

## 全局 Agent 透视与交互 · 2026-12-11

- [x] Web 与独立桌面 QA 已实测三处分隔线。面板从 953 拖至 1,171 px，详情可拉到 442 px，名称列可拉到 304 px。第 5 个事件的选中、取证与事件字段展开和树滚动位置均保留。390 px 窗口通过触摸拖高详情、取消手势、无横向溢出检查。尺寸按账号保存，拖动与回放使用独立状态。[桌面录屏](../output/playwright/agent-inspector-v2/panel-resize/panel-resize.mp4) · [桌面验收](../output/playwright/agent-inspector-v2/panel-resize/desktop-resize.json) · [窄屏验收](../output/playwright/agent-inspector-v2/panel-resize/web-responsive.json)
- [x] 按用户选择保留安装版，签名验证后的 BetterMe QA 使用独立账号目录和 32751–32753 端口。验收时 QA 与安装版同时启动过。最终预览使用本机 Gemma，选中第 9 个事件「读取简历」，可展开来源和跳转第 10 个事件核对回执。[桌面实拍](../output/playwright/agent-inspector-v2/trace-fidelity/desktop-preview.png) · [运行记录](../output/playwright/agent-inspector-v2/trace-fidelity/desktop-preview.json)
- [x] 全局轨迹已按原型还原实色方块、空白间隔、整行选中、树形连线和独立节点详情。Web 的两轮自由对话包含 26 个真实事件，桌面逐条审阅并另存的岗位任务包含 12 个。双端均验证方块与树的双向选择、键盘选择、同格事件、回放及标签切换。390px 下详情移至树下方，未测出水平溢出。[Web 验收](../output/playwright/agent-inspector-v2/trace-fidelity/web.json) · [桌面验收](../output/playwright/agent-inspector-v2/trace-fidelity/desktop.json)
- [x] 独立取证样例用本机 Gemma 调用了 `read_job`、`read_resume`，共 13 个事件。工具泳道按 Host 调用绘制，技能目录及无调用的回执进入「其他」。[取证回执](../output/playwright/agent-inspector-v2/trace-fidelity/tool-run.json) · [点击联动录屏](../output/playwright/agent-inspector-v2/trace-fidelity/trace-interaction.mp4)
- [x] 已核对相邻 BetterMe.app 的 894 个验收版 Web 文件，差异为 0。15,050 个 ASAR 条目均通过完整性检查，macOS 签名和独立目录启动通过，退出后运行时进程和端口均已关闭。
- [x] 定向 Web 160 项、Host 145 项、桌面 58 项通过。全仓类型检查 18 项、ESLint 与性能检查通过。标准桌面包逐项校验 15,050 个 ASAR 文件，独立用户目录启动和退出检查通过。
- [x] 新版双端分别跑完真实两轮会话和岗位审阅。每端 26 个对话事件，第 3 个事件按第一轮重跑产生 3 次实际模型调用，恢复产生 0 次。全局索引跳到岗位审阅第 10 个事件，创建未勾选分支，返回父任务后逐句核对、保存、重开、返回原稿。390px 三个视图横向溢出均为 0，减弱动效检查通过。[Web](../output/playwright/agent-inspector-v2/global/web-acceptance.json) · [桌面](../output/playwright/agent-inspector-v2/global/desktop-acceptance.json)
- [x] 通过系统菜单、侧栏和对话节点进入同一个透视面板。账号任务索引支持分页、搜索、按状态筛选。执行树、泳道、时序图、上下文与工作流联动。压缩变化使用运行时实际字节数，模型回执另列 Token。
- [x] 回滚或重跑在独立分支执行。自由对话和经历改写按轮次，岗位任务按检查点与可回放的只读调用，部分分析从原任务输入重新发起。切换保存未发草稿及附件，重新核对项目和记忆授权。
- [x] 本地 Gemma 使用合成数据从第 9 个事件重跑一次简历读取。父任务调用 2 次工具、3 次模型，分支调用 1 次工具、1 次模型，保留岗位证据并重新进入待补充状态。[取证分支回执](../output/playwright/agent-inspector-v2/global/live-tools.json)

## 自由对话决策与证据验收 · 2026-12-11

- [x] 首轮和重规划可按能力描述加载技能。模型可请求缺失材料，固定入口携带所需卡片类型。引用和编辑草稿沿用各自会话及权限。
- [x] 生成、审查、补充输入和退回规划共用原任务的预算。Host 复核正文短引、卡片类型与来源。执行记录展示请求输入、重新规划和证据校验。
- [x] 本地 Gemma 合成对照 5/5 达到各自交付目标，分别覆盖未共享简历的自然语言、明确卡片、缺表格、双组会议通知和可点击单选。记录见 `output/agent-loop-eval/gemma-uWAfSi/summary.json`。三段中文和五段中英双语按数量、语言和主题通过，见 `output/generic-delivery-eval/gemma-SiEBFv/summary.json`。
- [x] Host 47 项、Web 78 项、桌面 57 项及全仓 18 包类型检查通过。正式版与隔离启动通过的副本使用同一份 Host 和 Web，归档 15,050 项逐项核验通过。旧版在 `output/.app-backups/phone-agent-swap-j6bzvo9g/BetterMe.app`。
- [ ] 小模型写会议通知时多选 Grill-me。三段稿将目标方向写作已有实操经验。能定位输出引文不代表个人事实有依据，需持续做独立验收。

## V9.4 本机 Gemma 求职体验走查 · 2026-12-11

- [x] 安装包 Web、真实 Host 和本机 Gemma E2B 完成两轮英文准备、一次中文底稿对照，其中一轮走完 80 项含异常恢复的模拟操作。保存了逐句质量、实际导出、延迟分解和复盘证据。[走查与分版验收](../docs/planning/betterme-v94-gemma-journey-review-2026-12-11.md)
- [ ] 待实施的首批修复为多句编辑失败恢复、指标对象与职责校验、历史投递归属和面试改期提醒。本轮为评审和规划。

## 岗位任务执行透视 V2 · 2026-12-11

- [x] Host 的模型请求与工具回执关联父节点、调用和重试。AG-UI 传脱敏数值和游标，已授权任务提供证据原文。共享工作室沿用原审阅状态，支持纸面词级差异、逐条批准和另存。
- [x] 新分支保留根额度。定向测试覆盖跨重启按句重跑、按原参数重读、退回选材、找回历史稿和旧记录兼容。Web 68 项、Host 41 项、桌面 57 项通过。
- [x] 本地 gemma4:e2b-it-qat 双端隔离验收。两端原任务各收到 12 个事件，节点 8 分支只额外调用 1 次模型，节点 10 恢复分支调用 0 次。两端均核对 1 处、另存岗位版、重开并切回原稿。[Web 回执](../output/playwright/agent-inspector-v2/web-acceptance.json) · [桌面回执](../output/playwright/agent-inspector-v2/desktop-acceptance.json)

## 按本轮要求验收 · 2026-12-11

- [x] 全仓类型检查 18/18 通过，两处策略画布的任务编辑与草稿隔离测试通过。已同步本机桌面版，备份在 `output/.app-backups/dynamic-delivery-pail43yt/BetterMe.app`。安装版与隔离启动通过的候选包共 2,694 个文件及链接一致，15,010 项归档完整，签名核验通过。
- [x] 本机 Gemma 同一会话从五段双语改为三段，保留指定主题、标题与语言，每轮三次模型调用。见 `output/generic-delivery-eval/gemma-OnWyEa/summary.json`。
- [x] 移除原面试稿专用任务协议。模型按用户目标选择一般对话或文本交付，确定数量、主题、语言、格式和验收要求，支持跨轮改稿和缺项重写。
- [x] 策略卡允许自定义任务，侧栏和工作台均保留原方案绑定、草稿和引用。校验未通过时可从原任务恢复。
- [x] 本机 Gemma 在隔离账号下生成 3 段中文、4 和 5 段双语，以及两组会议提醒。记录见 `output/generic-delivery-eval/gemma-iVS9A9/` 与 `gemma-NkeGCp/`。
- [ ] 四段稿曾把未提供项目写作既往经历。通用清单被反复误拒。结构通过率和真实内容质量需分别评估。

## Agent 后台查岗 · 2026-12-11

- [x] 正式安装版 a49012ed 真机 BOSS 查岗。上海 C#、.NET，公布月薪下限 25K，目标 30。中文输入法导致搜索词不一致，使用内置镜像校正后继续原轮。关闭面板和预览后，翻页从 9 次推进到上限 12 次，识别记录从 24 增至 32。符合 0、待核验 12、排除 20。点击窗口内 Agent 提醒后结果区获焦，原任务完成已读回执从 0 变 1。监测期系统镜像激活 0 次、前台采样命中 0/19,212，正式导入 0。[脱敏回执](../output/playwright/phone-task-notice/installed-real-20261211-152938.json)
- [x] 加入受限自主判断、输入校正、跨屏合并和隐藏角色提醒。上一轮 32 条卡片仅在内存重放，合并为 30 条，排除 29 条，待核验 1 条，符合 0 条。自动预算、原轮回跳和零导入在 Web 与 Electron 的四组模拟手机验收中通过，均在第 14 次翻页达到合成目标。
- [x] 新版 7166b971 已从验收快照替换正式安装版，15,050 项归档哈希、894 个 Web 文件和 8 个桌面运行文件通过核对。备份见 `output/.app-backups/phone-agent-autonomy-85tksw_q/BetterMe.app`。首次工作台连接复现旧签名失配，两项许可重绑后 F8 显示实时解码和反控开启。定向 234 项通过。[本轮脱敏验收](../output/playwright/phone-autonomy-20261211-ueXoZcEN/acceptance.json)
- [x] V9.7（04279e6c）合入后再次核对归档与磁盘文件，工作台实际复现旧许可失配。两项重新添加后断开旧流重连，F8 显示实时解码、开启反控与反控画布，已收起预览并恢复原自由对话草稿。Web 与 Electron 合成手机均回到原轮次，导入为 0。
- [x] `desktop:permissions` 可检查更新前签名、已安装版与运行中进程，按缺项请求并限时复查。新入口在独立 QA 包实测两项拒绝且前台激活 0 次。当前 V9.7 走兼容路径，带窗口预检需显式允许。
- [ ] 本机有效签名身份为 0，跨构建免重新授权仍需稳定签名和实际复测。新版自动纠错与动态翻页尚待新一轮真机验收。

- [x] 复用手机采集会话、AG-UI 与原桌面角色。自由对话支持启动、查询、暂停、继续、停止、查看结果，同一请求重试复用原轮次。
- [x] iPhone 实测恢复系统「连接暂停」、BOSS 双行搜索、输入法候选核对、指定窗口后台翻页。隔离 Web 与真机闭环的 30 条目标保留，限 3 次滚动，实际核验 9 条，1 条待确认，点击回原任务，零导入。
- [x] 真实视频流已连接，采集面板与手机预览在第 0 次滚动关闭。之后后台完成 5 次滚动、核验 13 条、待确认 1 条、符合 0 条。点击角色后同轮 ID、焦点、卡片数一致，两轮脱敏回执见 `output/playwright/phone-task-notice/real-receipt.json`。
- [x] 定向 Host 114、Web 79、桌面 29 项通过，Web 和 Electron 模拟手机未开预览与中途关闭共 4 项通过。候选包使用验收过的 312 个 Web 条目和最新手机 Host、Swift 助手，预检两项授权均 granted，arm64 包签名及启动、服务退出通过。工作树另有并行开发的面试记录 Web 类型和 career-node-replay 未使用导入告警。
- [x] 旧版 79125a11 完整备份至 `output/.app-backups/phone-agent-20261211-jc10h7op/BetterMe.app`，核对 2,670 个文件后正常退出并原子替换。原路径新版 22ba5a4f 的 2,671 个文件与候选版一致，签名、渲染、招聘服务、录屏和辅助功能均通过。用安装版主进程与渲染资源、隔离账号和模拟手机复测，关闭两个面板后滚动 9 次，30 条待审阅回跳同一轮，零导入。回执见 `output/playwright/phone-task-notice/installed-l662ky2j/closed-electron.json`。

## V9 求职主业务流 · 2026-12-11

- [x] V9.0 岗位版独立写入，切岗按原稿与岗位恢复草稿，取消收藏保留投递，今日优先展示已投递和 Offer 的到期事项。定向 Web 209/209，隔离 Chrome 完成跨岗、重开与首页跟进。验收脚本为 `scripts/verify-job-journey.mjs`。
- [x] V9.1 统一收藏与选段准备。定向 Web 108 项及独立来源、表单回归通过。Chrome 实测切岗后重开，A 的选材与未发目标在原岗位恢复。
- [x] V9.2 逐项决定、保存回执与指定版本导出已接通。定向 Web 83 项与审阅面板 51 项分别通过。Chrome 下载的真实 DOCX 读回 A 的指定内容，回到岗位可见同一份材料。
- [x] V9.3 已接通正式提交、未知结果核实、材料关联、实际时间、补录、多次申请、面试邀约和首页行动定位。投递组 68 项、首页组 24 项各自通过。跨时区与精度测试在上海和洛杉矶各 18 项通过。
- [x] V9.4 已完成按轮次离线记录、逐题引用、按需本机核对、计划、独立换题和自评回查。复测时补齐了草稿与已确认提醒并存、未保存练习折叠保护和输入冲突检查。Web 35 文件 383 项、Host 与接口 33 项、桌面 57 项各自通过。
- [x] 最终构建两条 Chrome 路径各通过 8 项检查。类型、Lint、性能、桌面构建、签名和更新前后两次隔离启动通过。安装后 889 个 Web 文件校验一致。[验收与回退记录](../docs/planning/betterme-job-journey-v9-acceptance-2026-12-11.md)。

## 求职主业务流评审 · 2026-12-11

- [x] 以合成双岗位走查收藏、准备、手动改稿、材料快照、投递阶段和沟通，核对采纳、跟进和复盘代码。交付 [V9 分期与 12 条验收路径](../docs/planning/betterme-job-journey-review-2026-12-11.md)。
- [x] 评审时的定向 Web 测试 118/132 通过。V9.0 已隔离手机采集状态订阅并恢复全组测试。

## 策略画布生成面试稿 · 2026-12-11

- [x] 伴侣和工作台传递选中的策略卡。恢复、网络超时和中断保留当前输入及引用。旧占位话术隐藏复制入口，原消息保留。
- [x] 原样回放承诺和占位卡，三次校验失败后停止。长历史、含练习项目和旧会话重试分别用本机 Gemma 一次生成四段双语稿。合成结果见 `output/interview-script-delivery/`。
- [x] Host 42、Web 130、桌面 57 项测试通过。类型、静态检查、性能守卫通过。
- [x] 侧边浏览器原会话已显示“回复不完整”和手动重试入口。桌面构建、隔离启动、签名和归档完整性通过，已同步本机应用，旧包留在 `output/.app-backups/interview-scripts-sha7zsho/`。

## V8 记忆与上下文 · 2026-12-11

- [x] 分段英文改写保留字段和句子坐标。5,000 字节上限按选择和确认时间排序，溢出只关闭涉及字段的自动改写。
- [x] 明确更正自动生效、撤回和同声明职责复用。技术亮点归项目，三次独立手改可预览候选技能。按字段记录反馈，低效可选技能降权。
- [x] 模拟面试按根工作区与双语主题召回。已连接独立换题复测和有效进阶判断，支持暂缓、解决、恢复和撤回。
- [x] 本机 Gemma 的双句组正确定位并精简 50/50，对照 25/50。单句 50/50。独立临时项目与两岗位全链路实跑，三分钟后本地整理一次，第二岗位重复追问 0 次。见 `output/memory-v8/acceptance.json`。
- [x] 最终定向 Host 99、Web 41、桌面 54 全部通过。工作区类型检查、Lint、性能守卫、构建、打包、签名检查、隔离启动和应用同步通过。
- [ ] 31B 云端因账户额度未能评测。真人使用私人简历的主观体验待本人验证。

## 选区注释、对话分流和技能实测 · 2026-12-11

- [x] 自由对话、完整工作台均支持一条消息中引用多段并独立回复。Host 校验会话内的来源消息，回复上下文折叠后保留引用和注释。引用、澄清回答和截图中的在职陈述留在原对话。
- [x] 隔离浏览器验证连续拖选、修改、切会话恢复、空主输入框合并发送、跨段高亮。截图见 `output/playwright/reply-quote/annotation-expanded.png`。
- [x] 执行记录区分模型看到技能、主动加载、受预算限制和可选卡实际产出。本机 Gemma 4K 的 7 题各三组对照达标 6、4、6 题，实际选择卡 3、0、3 题。前四题参与调试，后三题各组均完成两题。重跑入口为 `apps/agent-host/scripts/eval-chat-skills.ts`。
- [x] 单独验证 Gemma 按两条注释归纳到期日与求职状态。事实正确，模型随后多追问了一次。样本在 `output/playwright/reply-quote/gemma-annotations-final.json`。Web 104 项、类型检查、Lint、性能检查、桌面打包和隔离启动通过，14,983 份 ASAR 内容散列一致。已同步 `../BetterMe.app`，前版备份在 `output/.app-backups/chat-annotations-qcu00bzb`。
- [ ] 本机回环连接曾超过 1 秒，Host 探测和桌面隔离测试有间歇性超时。职业任务上下文完整性用例仍期待大工具结果全文，与现有摘要投影存在差异。

## V6 自动记忆与真实模型验收 · 2026-12-11

- [x] 项目确认捕获已引用依据。按账号、工作区、简历与项目过滤，持久化散列检索词和本地 int8 向量，回读时定位原片段。软漂移显示复核提示。
- [x] 本人审阅修改、驳回理由、证据问答产生待确认更正，面试弱项保留可撤回引用。简历按项目跨语言匹配，长期偏好供本地模型读取。
- [x] SKILL.md 支持写作和模拟面试的检查指令、范例、反例及作用范围。已验证启用、停用、回滚与旧任务重验。
- [x] 本机 Gemma 端到端对合成项目理解、英文简历和 3 分钟空闲整理实跑。发现跨表述的语义冲突，核对原话和撤回后的页面失效。
- [x] 真实模型 10 例 × 5 次 × 两组场景 × 开关对照。启用记忆后基础组有效改写 49/50，最终边界 50/50。对照组实际改写 50/50。双句组正确选句 27/50 → 50/50，命中目标且精简 25/50 → 28/50。来源见 `output/memory-v6/gemma-memory-results.json`。
- [x] 类型检查 18/18、Lint 和性能守卫通过。Host 128、Web 99、桌面 54 项回归通过。macOS 本机包签名、独立启动、14,965 个归档文件完整性与安装核对通过。
- [ ] 多句组仍有 22 次选对句子后保留原文。KV 缓存真实命中率与真实个人资料效果待单独测量。

## 自由对话按需加载技能 · 2026-12-11

- [x] 给普通对话及本地精简上下文提供可选技能目录，按当轮选择加载说明，计入同一模型预算。显式交互卡可单选、多选、补充、跳过，策略推荐由模型声明。
- [x] 通过 AG-UI 将交互回答绑定至任务、版本和原回复。合成 Host 35 项、Web 与 HTTP 71 项、桌面 54 项通过，隔离浏览器实测多选及提交。macOS 签名包独立启动与关闭通过。
- [x] 开发版 Agent Host 已重启。打包时并发写入构建日志导致归档缺失 32 字节，用同哈希内容修复，逐项验证 14,965 个归档成员。保留本机较新的镜像服务，组合新版网页后通过独立启动和签名验证，已原子同步。旧版位于 `output/.app-backups/agent-skills-BwNAcNrt/BetterMe.app`。
- [ ] 用获准的实际模型评估什么时候选择技能、什么时候直接交付，以及连续追问的质量。

## 职业记忆层 · 2026-12-11

- [x] 记忆中心汇总账号内更正。原字段不变可明确复用到同一简历的新版本，原文变动时需要明确选择新字段并确认。
- [x] 项目记忆保存经过确认的项目证据引用。限定项目范围检索，回读核对授权、原文、行号与版本，支持主动撤回。
- [x] 双时态长期偏好覆盖城市、岗位、工作方式。空闲整理计划可恢复，输出需核对的重复、差异和失效来源。
- [x] 首个指标核对 Skill 支持生成候选、固定用例核验、启用与回滚。启用记录的修订号使依赖旧选择的任务停止。
- [x] 项目理解向简历任务交接版本化引用。合成测试覆盖跨版本成功、同名隔离、原文变化、撤回、无原文外发和重新授权交互。
- [x] 工作区类型检查 18/18，Host 53 项、Web 98 项、桌面 53 项通过。桌面构建、打包、签名和独立配置启动通过。
- [x] V5 已同步，随后已升级到 V6。

## Agent 悬浮人物遥测 · 2026-12-11

- 对照 Agent Speed 的 `OrbCharacterReadings.swift`、`MachineCounters.swift`、`PerfEvaluation.swift` 和人物动画参考。BetterMe 直接消费已核对的任务和工具事件，桌面 IPC 仅接收阶段、工具标识、计数和速率。
- 隔离 Chromium 实跑 Ollama `gemma4:e2b-it-qat`，验证侧栏打开时人物保留、执行记录自动折叠、17 tok/s 请求均速、同模型样本累计后的性能指数、主机上下行和本地 $0。独立 Electron 验收确认真实立绘、置顶、点击开侧栏、运行速度环和 11 tok/s 收尾读数。截图见 `output/playwright/agent-telemetry/`。
- 全量类型检查、lint、性能守卫、47 项 Web/Host 回归、53 项桌面测试及发行包启动检查通过。本机 `../BetterMe.app` 已原子同步并验证签名。旧应用备份于 `output/.app-backups/agent-telemetry-2fhl5d5z/BetterMe.app`。

## 自由对话实时执行过程 · 2026-12-10

- [x] 接通实时执行阶段、停点原因、自动校验重试和工具状态。完成及停止收为可展开执行记录。
- [x] 隔离 Chromium 连接真实 Agent Host 与本机 gemma4:e2b-it-qat，从受控长度截断原地恢复，执行记录核对两次真实派送、失败原因、校验和最终 412 输入 / 95 输出 token。工具失败由合成回归覆盖。
- [x] 53 项相关回归、ESLint、性能规则、Web 构建及桌面启动和签名检查通过。浏览器服务与本地桌面包已同步。Web 测试类型检查仍有既有的 Atlas 断言类型错误。

## Agent 伴侣 AG-UI 执行记录 · 2026-12-10

- [x] 自由对话发送和恢复监听 AG-UI 状态，完成后保存每次执行的阶段和可用用量。旧回复可通过既有只读任务查询展开实际阶段。
- [x] 改写卡显示实际模块名。浏览器核对标注消息的折叠记录、实际阶段和审阅入口。53 项回归覆盖回复、模型切换、AG-UI 和恢复。
- [x] 浏览器服务与 Agent Host 已更新，本地 macOS 包通过隔离启动和签名校验并同步。全量 Web 测试类型检查仍提示既有的 Atlas 焦点断言错误。

## 本地 Gemma 澄清回答恢复 · 2026-12-10

- [x] 通过真实任务回执确认长度限制与空正文，合成表单用本机 4096 上下文复现。
- [x] 精简同一 Ollama 任务的重试提示并关闭该次推理输出，不裁剪已授权对话材料。重发同一草稿走原任务，编辑后的草稿不会误重发旧内容。
- [x] 51 项相关回归、ESLint 和性能规则通过。Web 与 Agent Host 已恢复，桌面包通过隔离启动检查及签名校验后同步。全量类型检查仍受 Atlas 既有焦点断言类型冲突影响。

## agent-os 功能提交 · 2026-12-10

- [x] 分批整理共享协议、职业 Agent、官网查岗、手机采集、Agent 界面、桌面交互和文档。发布前核对暂存内容，测试账号使用合成身份，本机资料、原画包和安装包保留在 Git 之外。
- [x] 按现行协议对齐旧回归断言，保留对证据坐标、权限撤销、后台恢复和工具计费的检查。

## Agent Harness 持久恢复与外部边界 · 2026-12-10

- [x] 官网官方发现的同一搜索条件、待验证页面与候选凭据写入 SQLite，隔离数据实测三个独立 Node 进程依次保存验证停点、继续同一搜索并导入已核验岗位。账号隔离回归通过。
- [x] 官网源适配器可按 Host 显式配置使用断网 Chromium，回放测试覆盖验证墙不交给浏览器、区域复核及同站导航。Docker Desktop 在本机返回 503，真实容器未通过现场验收。
- [x] 独立 Agent Host、Web 服务、Electron 服务加载同一显式 operator 配置。A2A 外部 JD 委派模拟端点测试覆盖鉴权、跨重启查状态、重复消息和超时后防重放。
- [x] 检查 Code Mode 改写及重新加载建议后继续保留来源限制。项目模型回执区分 Host 测得的共用字节前缀和供应方报告的缓存 Token。
- [x] 隔离 Web 网关通过真实本地注册鉴权验证 A2A 对端列表，桌面通过隔离启动冒烟与签名校验并同步。上一包保存在 `output/.app-backups/harness-continuation-lrdo3mfc/BetterMe.app`。
- [ ] 验证真实招聘站验证码、外部 A2A 合作方、模型供应方实际缓存用量和全运行时统一来源追踪。

## Agent Harness 续跑与官网重查 · 2026-12-10

- [x] 职业任务面板接入 AG-UI 状态流，并可向同一任务提交带版本守卫的答复。旧任务操作仍兼容，观察断流仅回读任务。
- [x] 公共招聘页遇到人工验证时可查看对应站点，用户点选后只重查已有的同一公开 URL。识别受支持的同页结构化职位数据后复用原发布方与地区核验；合成上海 .NET 岗位端到端回归通过。
- [x] A2A 可委派确定性 JD 解析并持久化结果。相同消息可重读同一产物，变更原文复用旧消息标识被拒绝。
- [x] 96 项定向回归及全仓类型检查、lint、性能门禁通过。含本地角色素材的 macOS 桌面包隔离启动通过，已签名验证后同步至 `../BetterMe.app`，旧版保留于 `output/.app-backups/harness-continuation-7dgut6j_/BetterMe.app`。
- [ ] 该轮遗留项的后续状态见上方「Agent Harness 持久恢复与外部边界」。

## Agent / Harness 首轮实现 · 2026-12-10

- [x] 修复三条审查发现。职业循环重复读取后保留证据并暂停，工作区范围在查询时匹配，显式离线的运行必须获得 OS 沙箱。macOS 使用合成程序进行了实际本机网络对照，禁网模式的 connect 被系统拒绝。
- [x] 生产入口接入只读指数退避与抖动、结构化工具错误、两次修复上限、规则优先 JD 录入和项目回执批裁剪。保留最近核验和证据原文。
- [x] SQLite FTS5 与本机 Int8 向量联合召回已接到项目理解、简历定制、JD 匹配与模拟面试。个人陈述可按生效及历史认知时间投影。
- [x] Code Mode 使用一次性 MCP 调用引用，可并行执行并暂存建议。外部数据带污点标签，混合敏感字段的调用在外发前阻断。任务可用 AG-UI 查看状态，A2A 可调确定性 JD 解析。
- [ ] 仍需接通官网受限浏览器与人工接管、全局 retry/repair、跨调用缓存稳定前缀、跨工具污点、完整 AG-UI/A2A 与实机核验。

## Agent / Harness 清单审查 · 2026-12-10

- [x] 对照用户附件核查当前入口。22 项相关测试通过；合成任务复现重复读取只省工具调用、仍耗尽模型预算。记忆列表存在先截断后按工作区筛选的漏项。
- [x] 通用 macOS 进程沙箱在显式 `allowNetwork:false` 时仍生成允许出站规则。MCP 与导出另有收紧 profile，需分别评估。
- [ ] 统一 L1/L2/L3 容错、Code Mode 能力代理、生产污点账、锯齿波上下文编译、AG-UI/A2A 和全局混合召回尚未全部接入。该次条目记录实现前基线，当前进展见上方首轮实现。

## Agent OS 跨任务记忆

- [x] 面试复盘签发、撤销带版本的引用。训练通过 Host 复核原问，写作只能领取本工作区同版简历的已确认复测，并把复核依据随任务写入账本。
- [x] 已覆盖跨版本引用、重新授权屏蔽旧引用、伪造训练原问与写作事实边界的回归。
- [x] 核心 Host 回归 20 项、Web 回归 54 项、桌面回归 51 项通过；类型检查、lint、性能门禁、隔离启动通过。本机签名包已同步，开发 Agent Host 已重启，探测正常。上一版应用备份于 `output/.app-backups/agent-memory-20261209-bv14ty6f/BetterMe.app`。
- [ ] 实际面试资料和用户本地模型上的完整复测待验证。其他业务领域按同一引用机制接入。

## 手机查岗的四类记忆

- [x] 已获准的简历依据、本轮硬条件、个人长期偏好独立保存和使用。旧条件修改和跨账号写入受限。
- [x] 同类案例提供来源任务和人工纠正数。恢复先显示记录，核对当前来源后继续。导入回执按已确认选择幂等。
- [x] 116 项定向测试、类型检查、lint、性能门禁与 Electron 隔离启动通过。带签名的本机桌面包已同步，旧版位于 `output/.app-backups/phone-four-memories-20261209-n5vix96u/BetterMe.app`。开发环境 5179 Agent Host 与 5178 岗位服务已重启，来源探测与岗位服务鉴权检查通过。
- [ ] 真实招聘账号的恢复成功率和跨平台误收、漏收率待测。

## 2026-12-09 · 后台岗位核验与简历技术方向

- [x] Host 返回逐岗核验结果及证据；采集按符合数结束，单次最多核验 500 个候选。详情返回后重新观察列表并定位岗位。
- [x] Web 和 Electron 共用岗位详情、三态筛选和人工排除/撤销；仅符合项可在本轮结果中勾选导入。
- [x] 从当前简历可见的项目经历提取组合，用户选择后才传输固定的技术标签。优先搜索不足时尝试原始关键词，合格候选仍按原条件验收。
- [x] 106 项定向测试（Host 53、Web 41、桌面 12）、类型、lint、性能门禁和 Electron 隔离启动通过。合成岗位走通真实浏览器的筛选、纠正及导入。已校验并原子同步签名应用到 `../BetterMe.app`，授权重启 5179 后本机开发来源探测通过。
- [ ] 真实手机跨 App 的成功率、误收率和漏收率待测。跨重启检查点及运行中条件版本的验证见上方「手机查岗的四类记忆」。

## Agent 沙箱与 AG-UI 设计讨论 · 2026-12-09

- [x] [设计提案](../docs/planning/agent-host-sandbox-ag-ui.md) 对齐运行时执行边界、AG-UI 中断与恢复，列出后台查岗的端到端验收场景。
- [x] [Agent 可视化案例调研](../docs/research/agent-visualization-examples-2026-12-09.md) 对照公开案例与 BetterMe 已有界面，整理用户和开发者各自需要的可见信息。

## BOSS 详情页误判修复 · 2026-12-09

- [x] 使用反馈截图的 30 个 OCR 文字块复现误判。详情标题和底部操作区形成联合证据，优先于通用桌面文字判断。
- [x] 回归覆盖首个验证帧滞后、应用标题短暂缺失、验证码接管、从详情返回后搜索原目标。119 项相关回归、类型、lint、静态性能及隔离 Electron 冒烟通过。
- [x] 同步本机签名应用，上一版在 `output/.app-backups/phone-details-20261209-3jw7dgex/BetterMe.app`。用户确认后重启 5179 Agent Host，验证 localhost:5173 来源访问通过。Vite 与岗位库沿用原进程。
- [ ] 真实 BOSS App 上的连续采集仍待复验。


## 手机按目标查岗 · 2026-12-09

- [x] 城市下拉统一为 BetterMe SelectMenu。Chromium 在 960×780 和 390×740 验证单箭头、菜单可点、键盘选择和焦点回归。
- [x] 识别 BOSS 推荐流误入、逐卡核对原岗位和地点。上一轮的 25 条留在上一轮回执，新一轮使用所选上限和自己的审阅列表。
- [x] 本机 Gemma 可在结果偏离时选择继续或换词。合成链路保留上海 C# 全栈，排除深圳及 WPF 岗位，结果 1/40。118 项相关回归及隔离 Electron 冒烟通过。本机应用已同步，上一版在 `output/.app-backups/phone-target-20261209-o5sumqt3/BetterMe.app`。
- [ ] 真机招聘站搜索覆盖仍待确认。已经运行的 localhost Agent Host 将在下次启动时载入新逻辑。


## 手机后台操作 · 2026-12-09

- [x] 采集面板可收起、重新打开和恢复会话，后台可直接停止采集，镜像可独立断开。保留首次连接授权及登录、验证码接管。
- [x] 自动任务在 Agent Host 持有独立租约。停止采集只释放自身持有。iPhone 自动输入按进程投递，Android 继续走 ADB。
- [x] 162 项相关回归、类型、lint、静态性能、Swift 校验及隔离 Electron 冒烟通过，已同步本机签名应用。上一版备份为 `output/.app-backups/phone-background-20261209-qe_1lwv_/BetterMe.app`。
- [ ] 真实 iPhone 后台点击、滑动、中文输入以及跨 App 焦点行为待核验。


## 简历工作区性能快照 · 2026-12-09

- [x] 窄窗合成冷启 CLS 0.03942 → 0.00016，两处编辑区位移归零。相同 72 步拖窗的布局次数 75 → 6。知识库刷新保留原卡片，100 条来源的刷新最长帧中位数 128 → 58 ms。
- [x] 手机应用发现对已选设备复用同轮目标，合成 iOS 枚举 20 → 1；收起且暂停的寻岗每分钟请求 5 → 1；开发巡检 30 次请求 90 → 30。HUD 保留可追溯的慢请求及点击证据。
- [x] 清除生产启动包循环依赖。类型、lint、15 项性能预算、152 项相关测试、51 项桌面测试通过，签名与隔离冒烟通过，本机桌面包已更新。复测报告 `output/perf-bench/resume-20261209/复测报告.md`。

## 系统置顶 Agent 与右键快捷操作 · 2026-12-08

- Agent 悬浮窗与 BetterMe 的 Agent 面板可同时显示，单击立绘会打开面板。右键角色、比例、归位、名称、动效和显示方式可直接切换。原生菜单提供全窗鼠标穿透和恢复快捷键；执行者与模型仍由实际 Agent 状态决定。
- 正式 Web 与 Electron 已验证菜单、保持可见、实际 Agent 和隐藏恢复。macOS 系统层级高于独立普通应用，真实原生指针拖动、最小化恢复和穿透均通过。已同步旁侧 `BetterMe.app`，签名、隔离启动、打包入口和 255 张图片核验通过。截图和日志见 `output/playwright/agent-companion/`。

## 悬浮 Agent 的移动、缩放与原画细节 · 2026-12-08

- 原有 74px 角色按钮已换成无圆框的全身立绘。角色可拖动、按本机身份记住位置与大小；滚轮、触控板、双指、键盘与面板均支持调整尺寸。名牌按真实执行 Agent、模型和任务状态显示。
- 从 17 套本机授权素材提取同坐标的原画前后层，按需解码、待机局部摆动。姿势切换保留上一张，开启减少动态时使用完整原稿。正式 Chromium 验证了四角、刷新恢复、390×844 触摸、固定立绘与实际 Agent 名牌，录屏见 `output/playwright/agent-stage/Antigravity.gif`。
- 已同步旁侧 `BetterMe.app`。隔离 Electron 冒烟、严格签名、Web 构建一致性及本机运行时 255 张图片字节核验通过。角色与姿势定向测试 16 项、桌面回归 45 项通过。更广泛检查另见本轮验收日志中的 Agent 工作区测试可空值及 ChatGPT 套餐菜单文案断言。

## 窄窗口 HUD 诊断与顶部状态 · 2026-12-08

- 822×1115、12,000 岗位的合成 Chromium 对照中，开 HUD 70 秒的原生 CLS 从 0.2154 降至 0.0635，HUD 显示的 CLS 从 0.1168 降至 0.0262。筛选按钮横移 21 px、历史卡纵移 74 px、排序与岗位列表纵移 18 px 的三处归零。恢复采集和补地址动作保持可达。
- 预算区新增可滚动的分段归因，标出同帧包含 HUD 的布局偏移。固定预算区和长任务区，调优建议按需展开。模型历史失败保留在明细与用量，顶部及服务组按当前故障计数。隔离 Chromium 验证单次失败时运行正常、岗位服务断开时显示一项异常。普通模型菜单首开不再扫描本地模型。
- 正式 Web 产物从独立输出目录验收，桌面冒烟、严格签名和包体哈希核对后同步入本机 `BetterMe.app`，保留其 224 个本机角色资源及上一份签名副本。性能门禁 15/15。

## AgentSpeed 原画本机接入 · 2026-12-08

- [x] 从官方角色发布包读取 17 套 v3 立绘，校验目录与各包 SHA-256。187 张姿势图及 34 张头像和缩略图共 221 张，保留透明通道。来源与署名在 `output/agent-speed/pack/credits.json`。
- [x] 悬浮角色、角色面板、Dock 和 Agent 工作区使用同一份身份映射。面板可查看 11 种姿势。隔离 Chromium 验证默认 Codex、执行中 Claude Code、固定 Gemini 时执行栏身份、DeepSeek 双署名和缺图回退，截图与报告在 `output/playwright/agent-speed-originals`。
- [x] Web 与桌面构建、12 项角色及 45 项桌面回归、ESLint 和静态性能检查通过。使用 `--local-agent-art` 生成个人桌面副本，通过隔离启动、严格代码签名、ASAR 入口内容检验及 221 张图片的实际 HTTP 逐字节比对，已原子同步至 `../BetterMe.app`。安装与备份路径见 `output/agent-speed/installed.json`。

## Agent 角色扩展与 3D 模型 · 2026-12-08

- [x] 目录从 8 个扩至 18 个，所有 Agent 角色统一按 Agent 名称显示，执行通道与模型名称沿用确认的任务回执。
- [x] Codex GLB 使用三视图制作体积网格、材质与关节，包含待机、执行中、待关注、完成和姿势片段。模型与原作署名位于本地 `output/agent-3d`。
- [x] Chromium 验证模型旋转、姿势、减少动态效果、共享画布与按身份独立保存；正式 Web 构建验证导入错误提示、模型选择、刷新后恢复以及本机素材署名。
- [x] TypeScript、ESLint、静态性能门禁和定向回归通过。标准 Electron 打包的 `app.asar` 内容异常且试跑失败，本机副本复用已验证的桌面运行时，替换为最新 Web 资源并加入本机 Codex 模型。新副本通过隔离启动、招聘模块就绪和严格签名校验，已原子同步至 `../BetterMe.app`。

## Atlas 大索引、读事务与 HUD 归因追测 · 2026-12-08

- MapLibre 由 Atlas 统一响应真正的容器尺寸变化，首帧避免重复设置投影。同一 12,000 岗位操作的两轮对照中，resize 次数 7→3，容器尺寸计算次数 17→9。正式构建已验证真实岗位浏览、筛选、清空、2D/3D 切换和两个后端的 HUD 遥测。
- 浏览捕获按账号过滤的 SQLite 快照与同步游标在同一 WAL 读事务内。连续写入时可复现的旧 HTTP 409 在新构建变为 200。地图参考缓存绑定账号快照，每快照保留至多 16 批。重复读取 12 批的首字节耗时之和由 223/201 ms 降为 47/112 ms。备用 reader 按需加载并通过故障接管测试。稳定库冷 browse 和首次 query 的两轮对照没有显示稳定提速。
- 两个补全观察者共享一次状态读取，打开寻岗详情时使用分页响应的提醒计数。慢任务、凭据切换、分页失败及取消隔离通过专项测试。HUD 保存导航分段、首次可见性和长帧来源，交互按浏览器 ID 合并，后台启动 LCP 估算标注来源。
- 类型检查 18/18、性能预算 15/15、桌面回归 45/45。并行打包后使用独立输出目录重建并验证 Web 和运行时哈希，macOS 桌面冒烟通过，已同步 `../BetterMe.app` 和本地 release。

## 桌面角色跟随 Agent · 2026-12-08

- [x] 新增八个全身立体风格的本地 WebP 角色，接通 Agent 回执、自动跟随、固定角色、原有萌宠与自定义素材。悬浮窗、底部 Dock、Agent 工作区及系统设置共用角色偏好。
- [x] 回归覆盖同工作区并发、执行期间切换模型、任务结束后回到当前选择以及身份隔离。悬浮角色测试覆盖固定角色、切回跟随和原有动图。
- [x] Playwright 在真实应用界面验证 Claude Code 到 Codex 的切换、固定角色持久化、八个角色解码与工作区同步。macOS arm64 打包冒烟及严格签名校验通过，本机 `../BetterMe.app` 已同步。角色二创预览独立存于本地 `output/imagegen`，附作者署名及非商用使用说明。

## 岗位地图与性能 HUD · 2026-12-08

- Chromium 158、Metal、1,500 个合成岗位、真实 SQLite。同一操作序列两轮整页 CLS 从 0.1982 / 0.2018 降至 0.0230 / 0.0227。HUD 开启 60 秒的长任务从 64 / 76 降至 3 / 7，总阻塞从 215 / 520 ms 降至 16 / 47 ms。十次搜索输入的 Event Timing P95 从 152 / 136 ms 变为 112 / 144 ms。
- HUD 移到身份门控之内、工作台布局之外，按帧合并采样通知，拖动不触发 React 重绘。Atlas 的被动通知进入面板，冷启动首批岗位与分页同步出现。隔离 Chromium 验证了三个宽度和历史断点恢复时的工作台位置，也验证了锁屏后 HUD 不可点击，同账号重登可继续操作。
- 桌面 HUD 统一读取岗位服务的 `GET /api/v1/perf`。两轮中 Agent Host 和岗位遥测每轮各成功 17 次。隔离场景的 LCP 仍由延后加载的桌宠媒体触发。数值、采样步骤与环境见本地 `output/perf-bench/atlas-hud-20261208.json`。
- Web 与桌面共同交付通过对照的固定源码版本，避开同期桌宠开发。BetterMe.app 1.5.0 冒烟通过，渲染器与招聘模块就绪；已将同一产物同步到相邻 `BetterMe.app`，校验代码签名及包内 Web 资源。相关页面回归 174 项、HUD 回归 16 项、桌面回归 45 项通过，性能门禁 15/15。

## Era-IV Priorities 1–3（Wave 5 壳层/解耦/R-01–R-08 引擎 + 4 份正式 ADR + `BetterMe.app` 原子同步） · 2026-12-07

- [x] **Wave 5 · `App.tsx` 瘦身（`409L`）、`@layer` CSS 级联与规范 `workspaceKey`（`w5-app-css-layers`）**：拆分 `apps/web/src/App.tsx` 至 `apps/web/src/app-shell/`（`useAppCareerOrchestration.ts` `513L`、`useAppNavigationAndShortcuts.ts` `506L`、`AppWorkspaceStage.tsx` `364L`、`AppStatusFooter.tsx` `227L`），统一共享 `GrowthJourneyWorkspace` `KeepAliveSlot` 与规范 `workspaceKey`；在 `apps/web/src/index.css:1` 声明 `@layer reset, tokens, primitives, shell, plugin, overrides;`，补齐 `workspace-theme.css` 暗黑桥接，并将三大样式单体（`primitives*.css`、`dynamic-island*.css`、`atlas-craft-*.css`）拆分为 `< 550L` 模块。
- [x] **Wave 5 · 包边界解耦、全球化契约与开放任务插件注册表（`w5-plugin-decoupling`）**：在 `packages/agent-contracts/src/task-plugin-registry.ts`（`313L`）落地 `TaskKindPluginRegistry`（13 个受保护内置任务 + 可扩展领域插件）；将共享契约迁入 `@better-me/opportunities` 并清零 `apps/web/src -> job-service/src` 跨应用私密引用（`0` 处）；更新全球化 `LocalizedStringSchema`（兼容 `{ en }` 与 `DraftDocumentSchema` `ZodPipe`）、自托管 OIDC、可配置本地/翻译模型、可配置 learning slug 及前端轮询收敛/PDF 文档缓存/受管 JD 任务路由。
- [x] **Wave 5 · 前沿引擎 `R-01`–`R-08` 全栈落地（`w5-frontier-engines`）**：实现 `R-01` XY-Cut++ 多栏 PDF 切分、`R-02` `SqliteHybridVectorStore`（FTS5 + int8 向量 + Weighted RRF `k=60`）、`R-03` 无损指针折叠 `compileMultiTurnTaskContext`（撤权全清）、`R-04` *Claimify*/*FullCite* UTF-16 锚点与跨经历错引守卫、`R-05` MCP SHA-256 防篡改钉扎 / `DeferredMcpToolCatalog` BM25 懒检索 / *CaMeL* 污点外发阻断、`R-06` 守隐私 3 层 Pareto 级联路由、`R-07` `HostHardwareLeaseManager` 围栏 `cua-driver` + `phone-use` 反射 FSM，以及 `R-08` `pass^k` 与 Rogan–Gladen 裁判无偏校准。
- [x] **4 份正式 Era-IV 架构决策记录（`docs/adr/0001..0004-*.md`）**：完成 `0001-sequoia-desktop-os-shell-and-app-manifest.md`（`38L`）、`0002-hardware-lease-and-phone-use-safety-boundaries.md`（`37L`）、`0003-open-source-apache2-and-optional-siwc-isolation.md`（`39L`）与 `0004-frontier-engines-r01-to-r08-architecture.md`（`32L`），全部 `< 150L` 且零本机用户路径/个人邮箱字面量。
- [x] **全门禁验证、桌面打包冒烟与 `BetterMe.app` 原子同步**：`pnpm perf:guard`（0 违规）、`pnpm typecheck`（18/18）、`pnpm lint`（0 告警）、`pnpm test:resume-quality`（98/98）、`pnpm test:desktop`（45/45）、`pnpm test:unit`（6,311 pass / 0 fail）、`pnpm perf:ci`（15/15）、`pnpm desktop:build && pnpm desktop:dist -- --dir && pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`, `code: 0`）、`../BetterMe.app` 原子同步（`app.asar` SHA-256 `113b1c03cb4c45e6b07105baba0328f51c6878f8611a46b0c8a8259477a78360`）、严格 `codesign` 与 `pnpm memory:check` 全部通过（备份保留 `output/.app-backups/era4-closure-20261207/BetterMe.app`）。

## Phase 0 全栈 P0 治理、23 大单体深模块化拆分（`< 600L`）、全量单测清零与双端同步收口 · 2026-12-07

- [x] **6 轨全栈 P0 安全、多租户与数据完整修复**：落地网关/SQLite/IDB/localStorage/Antigravity Profile 按 `ownerId` 严格隔离与 OIDC 绑定会话保护、V7→V8 `owner_id` 列先于索引迁移（`sqliteQueryPlanScans = 0`）、独占 `HostHardwareLeaseManager` 与前端 A→B→C 租约重绑、Ollama `>=0.5.0`/`0.40.15+` 与 `win32` 回环兼容、Electron 预编译 `iphone-mirror-helper` + 稳定 `canonicalBin` 保 TCC 权限 + Swift `O_NOFOLLOW`/`NSLock` + 独立 `preload/hud.ts`（`script-src 'none'` / `isStarHudSender` / `sandbox: true` / 32B 随机令牌 / 剥离 `DYLD_*`/`LD_PRELOAD`/`NODE_OPTIONS`）、锁屏草稿与 `isolatedFactBase`/`stabilizeSyncedResumeViews` 防覆写、双栏 PDF XY-Cut++ + DOCX 表格与扫描件检测、许可证隔离及全仓 PII/IP 脱敏。
- [x] **23 巨型单体深模块拆分（全部严格 `< 600L`）与架构边界提纯**：引入 `TaskKindDescriptor` 任务分发表、声明式 `desktop-app-registry.ts` 与共享 `ProposalReviewPrimitive.tsx`，清零 `packages/* → apps/*` 及 `agent-host → web` 逆向导入，将 23 个核心巨型 `.ts/.tsx/.css` 文件全部拆解至 `< 600L` 且维持 `0` 环形分块。
- [x] **清零全部 19 项历史 `pnpm test:unit` 失败（11 个测试套件）**：修复 `AiModelSelect.tsx` SSR/Node 环境 `Node is not defined`、在 `main.tsx` + `FirstRunGuide.tsx` 阻止紧急恢复页（`?recovery=` / `.recovery-screen`）自动弹出欢迎引导、分离 `studio-materials.css` 过渡/Lite 规则至 `desktop-window.css`/`scroll-perf.css`、补齐 `AutopilotStudioWorkspace.tsx` `.studio-live-summary` 事实库要点数无障碍读数，并对齐单任务模型绑定、`privateJournalOnly` 迟到归档 `revision` 保持、卡片地点回补与英文导入弹窗断言。
- [x] **全仓零失败门禁与 `BetterMe.app` 原子同步**：`pnpm test:unit` **`6,293` 项 `0 fail`**（`6,273 pass / 0 fail / 20 skipped`）、`pnpm test:desktop` **45/45 PASS**、`pnpm typecheck` **20/20**、`pnpm lint` **0 告警**、`pnpm perf:guard` **0 违规**（1,489 文件）、`pnpm perf:ci` **15/15 PASS**、`pnpm desktop:build` + `pnpm desktop:dist -- --dir` + `pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`, `code: 0`）、严格 `codesign`、`<USER_HOME>/Documents/Private/简历/简历Agent/BetterMe.app` 原子同步（`app.asar` SHA-256 `f14d25affd760afa57f04a6eb57d411a57aa69b50d55847f24aac5ec5d997b46`，清理冗余历史 `.app` 备份并保留 `phase0-closure-20261207`）与 `pnpm memory:check` 全部通过。

## 证据检索内核中英双语查询扩展层（`bilingual-tfidf-v3`） · 2026-12-07

- [x] **确定性中英双语概念词表与单向桥接器（`apps/agent-host/src/kernel/evidence-bilingual.ts`）**：内置 24 组工程、架构、工控调度与外企 STAR 双语概念组，采用严格词边界正则与连字符/空格归一消除缩写词子串误报，并带有界 LRU 记忆化缓存。
- [x] **版本化结构化双语检索与评测溯源兼容（`evidence-retrieval.ts` + `context.ts` + `evals/resume-quality/{version-matrix,capability-composition}.mjs`）**：将默认检索策略升级至 `bilingual-tfidf-v3`，完整保留 `bm25-v1` 与 `hybrid-tfidf-v2` 历史评测确定性；自动赋能 `CareerTask`、`JdMatchTask`、英文 `MockInterviewTask` 与 `ProjectStore` 跨语种证据挂载。
- [x] **双向跨语种回归单测、桌面运行时重编与门禁校验（`evidence-retrieval.test.ts` + `agent-task-kernel.test.ts` + `agent-context-integrity.test.ts`）**：验证 EN→ZH 外企 JD 召回、ZH→EN 代码召回与短词防误触，内核与评测 **64/64 PASS**、`pnpm test:desktop` **43/43 PASS**、`pnpm perf:guard` **0 违规**、`pnpm lint` **0 告警**、`pnpm typecheck` **20/20**、桌面 `dist/runtime/server.mjs` 同步构建通过。

## `ChatGPT & Codex` 选模弹窗 1px 垂线对齐、零跳动切换与级联用量精修 · 2026-12-07

- [x] **人本身份展示、哈希剥离与页脚去重（`ChatGptComposerMenu.tsx` + `chatgpt-composer-menu.css` + `DesktopEvalSettings.tsx`）**：清理 `· c66683` 内部哈希泄露，单账号胶囊直观展示 `南枫 · <USER_EMAIL>` + `已过期`，页脚副行展示邮箱与 `PKCE 本机隔离会话 · 零静默付费回退`，消除三处文案重复。
- [x] **1px 像素边缘对齐、右上分段器锚定、`Codex CLI` 去套娃与诚实 `用量` 置顶（`ModelPickerPopover.tsx` + `model-picker-popover.css`）**：对齐 `ChatGPT 账号`、授权舱、`查看用量明细` 与顶栏分段器左右垂线（`x=431..787`），将 CLI 刷新按钮移入槽位顶栏消除切换跳动，移除 `待登录` 单槽位矛盾 `✓` 与嵌套双层框，替换裸反引号为 `.bm-right-inline-code` 胶囊，并在 `ChatGPT/Claude` 页签置顶 `Claude 与 GPT 模型`（含 `ChatGPT 套餐直连 · 待重连` 行），通过 `pnpm perf:ci`（15/15 PASS）与 `BetterMe.app` 原子同步。

## 系统设置（`DesktopSettings`）全部 10 个子页 macOS Sequoia 视觉与细节深度重构 · 2026-12-07

- [x] **全局双栏壳层、10 色分类 Squircle 图标与通用控件归一（`desktop-settings-polish.css` + `DesktopSettings.tsx`）**：修复搜索框内嵌白底、补齐搜索清空键与侧栏逻辑分组线，为 10 个分类配备独立宝石渐变 Squircle 徽标（解决 `辅助功能` 与 `工具与授权` 图标重复），新增子页 `.os-settings-page-head` 头部身份栏，并将全设置页原生 `<select>` 统一升级为 `appearance: none` 单行自绘箭头控件（消除双行折行塌陷），统一 `4px` 精细滑杆、`38×22px` 开关与立体 `.bm-kbd` 键帽。
- [x] **10 大设置子页逐页视觉与交互打磨（`DesktopSettings.tsx` + `DesktopWallpaperSettings.tsx` + `DesktopShortcutSettings.tsx` + `AgentReaderTools.tsx` + `NativeToolConnections.tsx` + `DesktopMcpSettings.tsx` + `DesktopSourcesSettings.tsx` + `DesktopEvalSettings.tsx` + `AgentSidebar.tsx` + `GlobalWorkspaceOverlays.tsx`）**：完成 `外观` 色点速览、`桌面与 Dock` vork `2×2` 网格 + 单一右端滑杆读数 + 首屏缩略图 `eager` 解码、`快捷键` 即时过滤工具栏、`辅助功能` 3 项舒适度开关 + 键盘/外观捷径、`模型与推理` 实时模型/底座胶囊、`工具与授权` 动作按钮解耦 + 折叠手风琴 + 7 款 CLI 品牌徽标与语义状态胶囊 + 冷启按需挂载、`MCP 本地连接` 工具芯片与 Cua 三列底对齐输入、`外部来源与凭据` 内联刷新与虚线空态卡、`领域基准评测` 单点胶囊修复与 CLI 芯片、以及 `联网与外部协作` 能力边界矩阵。
- [x] **实机浏览器两轮全覆盖巡检、门禁验证与 `BetterMe.app` 原子同步**：在亮/暗双主题下逐页截图核验并自动修复 5 项微布局/裁切缺陷；`pnpm perf:guard`（0 违规 / 1,341 文件）、`pnpm typecheck`（20/20）、`pnpm lint`（0 告警）、8 组设置与外壳单测 + `pnpm test:desktop`（43/43）、`pnpm desktop:build` + `pnpm perf:ci`（15/15 PASS）、`pnpm desktop:dist -- --dir`（`1.5.0` darwin-arm64）+ `pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`, `code: 0`）、严格 `codesign` 与 `../BetterMe.app` 原子同步全部通过。

## T3-Code 风格多平台与多账号额度中枢（Multi-Provider & Multi-Account Quota Hub） · 2026-12-06

- [x] **共享多账号契约与定价归一（`packages/agent-contracts/src/{antigravity-acp,multi-account-hub,career-task}.ts` + `packages/core/src/ai/pricing.ts`）**：落地 `NativeProviderIdSchema` / `NativeProfileIdSchema`（`default | acct_*`）、`AntigravityProfileSchema`（`default | agy_*`）、`formatNativeRuntimeSlot` / `parseNativeRuntimeSlot`、`NATIVE_CLI_MODEL_CATALOGS` 与 `careerRuntimeBinding` 透传，并扩展 `pricing.ts` 支持 Claude CLI 简写与多账号标签定价（`pricing.test.mjs` 12/12 PASS）。
- [x] **后端 Antigravity & Native CLI 多账号隔离池与 `--model`/`--effort` 透传（`apps/agent-host/src/{antigravity,native-tools,understanding,tasks}/*`）**：Antigravity 通过 `--gemini-dir .betterme-agy-profiles/agy_*` 实现多槽位隔离（零 OAuth 读/拷、`default` 禁删 `400`、`429` 标 `rate_limited`）；Native CLI 在 `<dir>/<id>/profiles/acct_*` 隔离并透传 `--model` / `--effort` / `-c model_reasoning_effort`；`#53` 修复 `IsolatedNativeProcess` 保留 `NativeToolError("rate_limited", 429)`（`multi-account-hub.test.ts` + 后端专项全绿）。
- [x] **前端多账号客户端、7 通道 3 列 `ModelPickerPopover` 与 429 一键切号（`apps/web/src/services/{acp-client,native-accounts-client,agent-task-transport}.ts` + `lib/{agent-task-runtime,agent-guidance,quota-fallback}.ts` + `components/composer/*` + `ChatGptComposerMenu.tsx` + `AgentCompanion.tsx` + `AgentWorkspace.tsx`）**：新增 `native-accounts-client.ts` 与 `quota-fallback.ts`，升级 7 通道左轨 3 列选模弹窗与 `.bm-account-strip` 槽位条 + 内联 OAuth/设备码登录（`#55` 严格按槽位隔离 pending 登录态），并在 `#54` 补齐 4 类真实 429 错误码翻译及 `available: false` 时保留健康 Antigravity 副号，落地 `QuotaAccountSwitchBar` 一键切号且保留草稿不自动重发。
- [x] **异构验收、性能门禁与双端原子同步（`#59`）**：`@mp-verifier` 签收 `[accepted]`（`pnpm typecheck` / `pnpm lint` / `pnpm build`、`pnpm perf:ci` 15/15 PASS、`App` `157.38 kB < 200 kB`、16 组单测 **179/179 PASS**、`F03` 1/1 PASS），完成 `pnpm desktop:build` + `pnpm_config_offline=true pnpm desktop:dist -- --dir`（`1.5.0` darwin-arm64）+ `pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`, `code: 0`）、严格 `codesign` 与 `../BetterMe.app` 原子同步（`app.asar` SHA-256 `f599500afe70654c447049bcc8f3b53ee8e3a011bb5cc71c114c31eb7d3adb40`）。

## 全栈第四轮深度性能优化（HUD 实测告警清零、DOM -75%、SWR 亚毫秒后端与窄窗 HUD 自愈） · 2026-12-06

- [x] **根治 `CLS 0.263 -> 0.012` 与冷启 `FCP -> 68.0ms`（`studio.css` + `App.tsx` + `StudioBootShell.tsx` + `index.html`）**：收敛工作区容器内 `.studio-loading` 的 `100dvh` 高度与 `641–940px` 视口锁定，补齐 `App.tsx` 首帧 `.cs-advisor-slot` 占位与 `shouldMountAgentGrowth` 门控，对齐 `34px` 顶栏并在 `index.html` 内联零脚本 Sequoia 首屏骨架。
- [x] **活动 DOM 削减 75%（`4,043 -> 996`）、视频壁纸遮挡守卫与 Agent 会话降耗（`DynamicIsland.tsx` + `AgentSidebar.tsx` + `DesktopShell.tsx` + `AgentWorkspace.tsx` + `agent-task-workspace.css`）**：闭合态按需卸载 `DynamicIsland`（顶栏节点 `643 -> 137`）与 `AgentSidebar` 非 Portal 外壳（`317 -> 55`），修复遮挡态滚动误唤醒背景 `<video>` 解码；`AgentWorkspace` 落地 `React.memo(AdvisorChatMessageRow)`、最近 24 条消息窗口化 + `content-visibility: auto`，以及 `/api/jd/sync-extension` 自适应 `3.5s/8s/15s` 轮询。
- [x] **后端慢路由 SWR 与 SQLite 只读快照加速（`antigravity/service.ts` + `server.ts` + `opportunities/map-references.ts` + `job-service/location-map-references.ts` + `browse.ts` + `application-runtime-worker.ts`）**：`AntigravityAcpService.state()` 落地 SWR、30s 快速态缓存与 `setImmediate` 后台 CLI 版本预热；补齐 `understandingRegistry` 扫描缓存与 15 分钟生产定价刷新冷却；落地 `JobLocation` `WeakMap` 摘要记忆化、`markImmutableToolOutput` 零拷贝缓存与只读 Worker 空闲快照预热。
- [x] **HUD 遥测隔离与窄窗 UI 自动修复、全量门禁及双端同步（`PerfMonitorOverlay.tsx` + `perf-monitor.css` + `perf-monitor.ts`）**：修复遮挡壁纸误告警与 `job-service` 页签路由串台，支持 HUD 拖拽定位，消除窄窗 `AGENT` 胶囊遮挡、门禁阈值串/`TBT`/`CLS` 副标题截断；新增回归单测并通过 `pnpm perf:guard`（0 违规）、`pnpm typecheck`（20/20）、`pnpm lint`（0 告警）、`pnpm perf:ci`（15/15 PASS）、侧边浏览器实机验证（`预算门禁 · 全部达标`）及 `pnpm desktop:dist -- --dir` + `pnpm desktop:smoke` + 严格 `codesign` + `../BetterMe.app` 原子同步（`app.asar` SHA-256 `574bcadcd7213830b93bc921be1666edae2185c07f6a3296d6162e1f23cca35a`）。

## 对标 Antigravity 2.0 截图全套 UI 视觉升级与双端同步 · 2026-12-06

- [x] **紧凑单列 `ModelPickerPopover`（`336px`）、深空星芒 `ThinkingDepthSlider` 与级联 `用量` 侧浮窗（`apps/web/src/components/composer/*` + `ChatGptComposerMenu.tsx` + `theme.css` + `workspace-theme.css`）**：收敛为单列紧凑选模卡（右上 5 通道胶囊、即时搜索、`⌘1–⌘8`、行内彩色强度标签与 `新 / D` 徽章），内嵌 14 颗星尘 + 四角星芒 `✦` 的深紫星云 `推理等级` 滑杆，新增按需拉取真实用量的自适应左/右/内联 `用量` 圆环进度浮窗，并将底部触发胶囊升级为 `Gemini 4 Neon Extra High` 行内彩色强度样式（`antigravity-composer-picker.test.tsx` 5/5、`chatgpt-ui.test.tsx` 9/9 PASS）。
- [x] **顶部灵动岛 Antigravity 2.0 `2×3` Bento 总览、钴蓝热力图与《浮士德》折算（`DynamicIsland.tsx` + `dynamic-island-analytics.ts` + `dynamic-island.css`）**：新增 `概览 | 模型 | 使用记录`、`全部项目 ⌄`、`全部 | 30 天 | 7 天`、`2×3` 真实遥测 KPI 卡片、钴蓝—靛紫 5 阶圆角方块热力图及 `你的 Token 用量相当于 X 本《浮士德》。`（`TOKENS_PER_FAUST = 53_596`），完整保留既有 `.os-island-*` DOM 合约（`dynamic-island-redesign.test.tsx` 5/5、`desktop-shell.test.tsx` 29/29、DynamicIsland 审计回归 6/6 PASS）。
- [x] **Agent 对话空态问候标题（`AgentCompanion.tsx` + `agent-companion.css` + `AgentEmptyPromptCards.tsx`）**：在侧栏自由对话与完整 Agent 工作台空态统一呈现 `[AntigravityArchMark] 接下来做什么, <Name>?` / `接下来做什么？`（`agent-companion-redesign.test.tsx` 4/4 PASS）。
- [x] **实机浏览器视觉巡检自动修复、性能门禁与双端原子同步**：在 Playwright 实机亮暗双主题巡检中自动修复 4 项 UI 显示缺陷（灵动岛底端半行裁切、`会话数: 0` 语义回退、级联用量浮窗 `overflow` 裁切、暗色全局对话框/输入框背景覆盖）；`pnpm typecheck` 20/20、`pnpm lint` 0 告警、`pnpm build` 11/11、`pnpm perf:ci` **15/15 PASS**、`pnpm test:desktop` 43/43、`pnpm desktop:dist -- --dir` + `pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`, `code: 0`）、严格 `codesign` 与 `../BetterMe.app` 原子同步（`app.asar` SHA-256 `2bf32e24f6b87d1ca2aa57b80c73d97e1253f5acc7b9aa9bfe72f10f5048423e`）全部通过。

## Google Antigravity ACP 集成、3 列选模与横向思考强度滑杆及实时 Agent 执行可视化 · 2026-12-06

- [x] **共享契约与计费基础（`packages/agent-contracts` + `packages/core`）**：新增 `antigravity-acp.ts`（`low/medium/high/xhigh`、`default/accept-edits/plan/auto` 严格禁 `yolo`、模型目录与 slug 编解码）与 `agent-execution-stream.ts`（`AgentExecutionEvent` / `AgentExecutionSummary`），扩展 `careerRuntimeBinding` / `AgentMessageMetaSchema`，升级 `pricing.ts` 剥离思考强度后缀并将 Antigravity Gemini 4 / Orchestrator 归为 `plan`（`pricing.test.mjs` 11/11 PASS）。
- [x] **后端 Antigravity ACP 驱动、SSE 实时流与验收修复（`apps/agent-host/src/antigravity/*` + `tasks/execution-stream.ts` + `server.ts`）**：接入官方 `agy acp --stdio --process-per-session --disable-telemetry --include-default-customizations=false --sandbox` 与相对 `--app-data-dir betterme-acp-<ownerShortHash>`，新增 `/api/v1/agent/antigravity/{state,probe,models,login}` 与 `GET /api/v1/agent/tasks/:id/stream?after=<seq>`，接入 `ModelUsageMeter`（`"Antigravity · <slug>"` + `kind: "native"` 自动归入灵动岛），并修复验收缺陷 `#30`（多轮 `prepareTurn` 清缓冲、CORS `Last-Event-ID`、`chat/types.ts` 对齐与 clamped `completed.summary` 一致性）。
- [x] **前端 ACP 客户端、3 列 `ModelPickerPopover` + 3 风格横向 `ThinkingDepthSlider`（`apps/web/src/services/acp-client.ts` + `components/composer/*` + `ChatGptComposerMenu.tsx` + `AgentTopBarStatus.tsx`）**：完成 ACP 客户端与 SSE 消费、选择态与顶栏同步；落地 3 列选模弹窗（Provider 左轨 + 即时搜索/`⌘1–⌘8` + 底部权限与 Google OAuth）及可切换 3 风格横向拖拽思考强度滑杆（`nebula` / `minimal` / `aurora`，支持 3 档上限橡皮筋阻尼与 Orchestrator `AUTO` 锁），并完成 `#29` 保留 `manual_terminal_required` 登录提示及 `#35` 浏览器巡检精修（双行右栏头、672px 防截断、`869px` 视口边界夹紧与宽态触发胶囊）。
- [x] **实时 Agent 执行可视化与 `PixelCrabCompanion` 像素螃蟹 HUD（`apps/web/src/components/agent-visualizer/*` + `AgentReplyMeta.tsx` + `AgentCompanion.tsx` + `AgentWorkspace.tsx` + `AgentSidebar.tsx`）**：实现纯函数事件归约、自动折叠 `ReasoningTracePanel`、语义 `ToolCallTimeline` 与可开关 `PixelCrabCompanion`（响应思考/读档/敲键/子代理/完成及 80%/95% 上下文压力），并完成 `#36` 浏览器巡检修复（`?workspace=agent` 隐藏悬浮萌宠防遮挡、`AgentWorkspace` 发送报错保留用户输入草稿与引用）。
- [x] **全仓验证、性能门禁与双端原子同步**：`pnpm typecheck` **20/20**、`pnpm lint` **0 告警**、`pnpm build` **11/11**、`pnpm perf:ci` **15/15 PASS**（`static-perf-guard` 0 违规、`App` `157.33 kB`、`preload` `773.9 kB`、0 环形分块）、13 组核心测试 **97/97 PASS**、`pnpm desktop:build` + `pnpm desktop:dist -- --dir`（`1.5.0` darwin-arm64）+ `pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`, `code: 0`）、严格 `codesign` 与 `../BetterMe.app` 原子同步（`app.asar` SHA-256 `da72498bd37767d452b19b8e0310a84f47c66e77302e79a0dcf6e080869f35c4`）全部通过。

## 工作区静默自愈、Vite 强缓存根治与 Apple Sequoia 一键恢复重构 · 2026-12-06

- [x] **根治 Vite 内部 workspace 包强缓存死锁（`apps/web/vite.config.ts`）**：将 `@better-me/core`、`@better-me/agent-contracts`、`@better-me/opportunities`、`@better-me/storage` 移出 `optimizeDeps.include` 并加入 `optimizeDeps.exclude`，保留 `@better-me/agent-contracts > hash.js`，彻底消除开发态 `?v=33bfff12` 1 年不可变缓存导致的导出失配。
- [x] **静默破缓存自愈与 3 步一键修复/备份引擎（`apps/web/src/components/atlas/module-recovery.ts` + `main.tsx`）**：实现 `clearStaleBrowserCaches`（清 CacheStorage + 注销过期 SW）、`inspectLocalDataSummary`（只读核验本机 `localStorage` 与 `IndexedDB`）、`downloadSafeLocalBackup`（剔除 token/apiKey 等敏感键）、`runOneClickWorkspaceRecovery` 及带 15s 冷却锁的 `?_bm_recover` 破缓存自动恢复与启动清理。
- [x] **Apple Sequoia 视觉重塑与默认隐藏异常源码（`RecoverableModule.tsx` + `module-recovery.css`）**：先交付可交互设计原型与方案审批，落地 Sequoia 柔光环境底、单层毛玻璃卡、52px 双层 Squircle 图标 + 进度环、单色高对比「一键修复并恢复」主按钮、3 步实时修复微轨、底部翡翠绿静默安全微点与按需弹出的脱敏「排查信息」抽屉（主页面默认 0 行异常代码）。
- [x] **测试验证与双端原子同步**：`atlas-module-recovery.test.tsx`（6/6 PASS）、`identity-gate.test.tsx`（2/2 PASS）、`agent-companion-redesign.test.tsx`（1/1 PASS）、`pnpm typecheck` 20/20、`pnpm lint` 0 告警、`pnpm build` 11/11、`pnpm perf:ci` 15/15 PASS，并完成 `desktop:build` / `desktop:dist` / `desktop:smoke` / `codesign` 与 `../BetterMe.app` 原子同步。

## Agent 侧栏「自由对话（AgentCompanion）」方案 A 重塑并双端同步 · 2026-12-06

- [x] **底部双行输入卡与按需隐私提示（`AgentCompanion.tsx` + `agent-companion.css`）**：侧栏与悬浮态统一为上行全宽自适应 `textarea`（消除单行挤压与双层矩形聚焦框）+ 下行 `[+图片] [完整模型选择器] [发送]` 动作栏；`8px` 常驻图片隐私说明改为 `chatAttachments.length > 0` 时按需展示并提升至 `11px`。
- [x] **顶部工具条瘦身与图标化语音开关（`AgentCompanion.tsx` + `AgentSpeechControl.tsx` + `agent-speech-control.css` + `agent-sidebar.css`）**：`<WorkspaceRecoveryNotice>` 改为仅 `recovery.error` 时显示，移除停靠态冗余标题行与底部 `42px` 工作台通栏，收敛为单行顶栏（左 `简历未共享 / 已授权` 显式隐私胶囊，右 `compact` 图标朗读开关 + `完整工作台` 入口）。
- [x] **四阶段工作流 2×2 零截断、诚实状态与显式授权保护（`AgentWorkflowStepper.tsx` + `proactive-intake.css` + `AgentCompanion.tsx`）**：改为支持收起/展开的 `2×2` 容器响应式网格（`>= 540px` 回归 4 列），修正未初诊时第 2 步「待初诊扫描」状态，拦截未共享简历时点击第 3 步的静默外发改为草稿+提示；空态去重「本机初诊规划」并以 `2×2` + 全宽「对话寻岗」呈现且在对话开始后自动隐藏。
- [x] **回归测试、浏览器复验与双端原子同步**：新增 `agent-companion-redesign.test.tsx`，关联单测 **14/14 PASS**、`pnpm typecheck` 20/20、`pnpm lint` 0 告警、`pnpm perf:ci` 15/15 PASS、实机浏览器截图复验通过，并完成 `pnpm desktop:build` / `desktop:dist` / `desktop:smoke` / `codesign` 与 `../BetterMe.app` 原子同步。

## 近期改动双轴审查与异构多模型并行修复及双端同步 · 2026-12-06

- [x] **Track 1（Codex 5.3 + 收口复核）：双层规划引擎数据安全与闭环修复**：修复 `upsert_milestone` 越界写盘、保留未传字段与写前 Schema 校验、`record.requests` 按序限 16 条并常驻 `createRequestId`、`add_action` 24 条上限与 `split_smaller` 工时守恒、`score` 门槛录分输入、`deadline_passed` 目标日重排、`runCommand`/StrictMode 竞态保护、`act.status` 本地化与 `GrowthWorkspace` `onNavigateRoute` 联动（`agent-plans.test.ts` 6/6、`agent-planner-workspace.test.tsx` 4/4 PASS）。
- [x] **Track 2（Claude Opus 5.5 + 收口复核）：简历标点共享化与伴写语言守卫**：抽离 `@better-me/core` `hasTerminalPunctuation`（支持引号/括号句尾）、补齐 `newfuture-flex`/`newfuture-block` `::after` 抑制、修复 `ResumeWritingCopilot` 空语种回退全量/`reopenSourceNote` 切镜/`editorLocaleMode` `stop()`，并在 `parseWritingReply` 落地确定性语言守卫（放行纯技术栈列表，13/13 PASS）。
- [x] **Track 3（Grok 4.7 + 收口复核）：灵动岛筛选隔离与准入配额口径**：新增 `providerIconId`、隔离单引擎今日与全账号历史口径、修复「最近调用」过滤后空态与角标、定时刷新重置倒计时、诚实呈现无上限 `∞` 与准入/观测区分（`dynamic-island-redesign.test.tsx` 4/4 PASS）。
- [x] **跨模型独立复核（Claude Sonnet 5.5）+ 二轮复审收口与双端全量验证同步**：补充修复里程碑级 `deadline_passed` 重排顺延、`split_smaller` 300 字截断、`GrowthWorkspace` `onNavigateToResume` 真实路由回简历、今日聚焦 `score` 卡片录分与夹紧、`handleCreate` 竞态保护及 `CareerTaskPanel` 选岗保留已选简历字段；`pnpm typecheck` 20/20、`pnpm lint --max-warnings 0` 0 告警、`pnpm perf:guard` 0 违规（1,315 文件）、关联测试 58/58 PASS、`pnpm desktop:build` + `pnpm desktop:dist -- --dir` + `pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`, `code: 0`）、严格 `codesign` 与 `../BetterMe.app` 原子同步（`app.asar` SHA-256 `1d2657e84460e0507d68c653652a931e5c110bec395d06ecaed8373abaabd3f3`）全部通过。

## 简历工作台视图切换胶囊打磨、中英文伴写防混乱适配与「在预览中定位」修复 · 2026-12-06

- [x] **左上角 `编辑简历 / 预览简历` 分段胶囊重塑（`ResizableWorkspace.tsx` + `writing-workspace.css` + `responsive-workspace.css`）**：回收无媒体查询条件泄漏至桌面单栏态的 `min-height: 44px`，为桌面端提供带 `PenLine` / `Eye` 图标的左对齐 28px 分段胶囊，同时保留 `<= 940px` 移动端 `44px` 全宽粘性触控条。
- [x] **编辑器与伴写中英文作用域同步与隔离（`FactEditor.tsx` + `ResumeStudioPane.tsx` + `ResumeWritingCopilot.tsx` + `resume-copilot.ts` + `packages/core/src/ai/experience-writing.ts`）**：实现 `FactEditor` `viewMode` 与 `previewResume.locale` 联动、`ResumeWritingCopilot` 工具栏 `中文 | EN` 作用域胶囊 + 异语种待处理数角标、`[中]/[EN]` 字段徽章、跨语种预览横幅提示、`localizeWritingIssue` 动态本地化历史持久化英文标题，以及 `writingMessages` 候选语言强约束。
- [x] **全篇写作检查「在预览中定位」自动切回视觉预览与高亮（`agent-navigation.ts` + `ResizableWorkspace.tsx` + `ResumePreview.tsx` + `resume-writing-observer.ts` + `ResumeWritingCopilot.tsx` + `resume-writing-copilot.css`）**：新增 `SHOW_RESUME_PREVIEW_EVENT` / `showResumePreview()`，在单栏或 ATS 模式下点击定位先自动切回「预览简历 / 视觉」模式并重定位高亮 `data-editorial-located="true"`。
- [x] **Agent 侧栏「岗位任务」方案 A（P0+P1+P2）卡片工作流重塑（`CareerTaskPanel.tsx` + `career-task-panel.css` + `career-task-ui.ts`）**：落地 3 步卡片流程（目标预设 + 就地选/贴 JD、字段全选/按经历分组/2 行截断/`[中文]/[EN]` 徽章、去重模型芯片 + 默认折叠预算与沙箱工具）及底部粘性授权启动栏与实时缺失项检查；`career-task-panel.test.tsx` + `career-task-panel-redesign.test.tsx` + `resume-studio-locale-and-tabs.test.tsx` 全绿（32/32 PASS），实机浏览器截图复验通过，并完成 `../BetterMe.app` 原子同步。

## 简历 Key Competencies 句末 `.;` 双标点根因修复 · 2026-12-05

- [x] **渲染层与导出层根因修复（`ResumeTemplate.tsx` + 3 套行内分隔模板 CSS + `markdown-export.ts` + `docx-export.ts`）**：识别前项末尾句号/分号/感叹号/问号并抑制行内 `; ` / `；` / ` / ` 与 ` · ` 叠字拼贴（`resume-punctuation-fix.test.tsx` 3/3 PASS）。

## 领域无关 Agent 双层规划引擎与私有求职档案校准 · 2026-12-05

- [x] **领域无关双层规划契约与确定性后端编译器（`agent-contracts/agent-plan.ts` + `agent-host/plans/*`）**：支持开放 `domain`、80% 周容量编译与每日 ≤3 聚焦、实证自动晋级里程碑、超期/过载/滞留偏差检测与乐观并发控制，并接入 `/api/v1/agent/plans` 路由。
- [x] **Web 端懒加载双层规划台与私有求职校准（`AgentPlannerWorkspace.tsx` + `agent-plan-client.ts` + `.agent-memory/careerObjectives.md`）**：挂载于 `GrowthWorkspace` 的独立懒加载页签（长期路线图 ↔ 本周冲刺/今日聚焦），同步完成受 `.gitignore` 保护的 `12/05 → 01/31` 校准里程碑与英文口语实操初稿。

## 顶部灵动岛 Obsidian Glass Bento UI 与用量分析升级 · 2026-12-04

- [x] **180 天历史持久化与账户配额字段透传（`usage-meter.ts` / `system-status-client.ts`）**：将 `MAX_HISTORY_DAYS` 扩至 `180` 天；透传 `AccountBudgetSnapshot`（`maxCallsPerDay` / `remainingCalls` / `revision`）并支持 `B` 级 Token 缩写。
- [x] **零编造分析助手与 Obsidian Bento 灵动岛深度重构（`dynamic-island-analytics.ts` / `DynamicIsland.tsx` / `dynamic-island.css`）**：实现 `总览/Codex/Claude Code/OpenCode/DeepSeek/Gemini` 等真实筛选条、真双视图切换（`usage` / `services`）、智能折叠今日明细条、修复每月 1 日周中月份刻度（`12月`）并输出活跃天数、Sparkline/热力图悬停实时读数与 5 阶强度图例、「核心链路 / AI 引擎与模型」分组及克制祖母绿徽章、高不透明度丝绒黑曜石玻璃表面（`0.955`）。
- [x] **三态实时视觉巡检、回归验证与双端原子同步**：Playwright 实机验证 `rich` / `empty`（零滚动 `703px`） / `services`（零滚动 `287px`）三态截图，`dynamic-island-redesign.test.tsx` 2/2 PASS、既有 8 项 DynamicIsland 审计用例 8/8 PASS、`perf:guard` 0 违规、`pnpm typecheck` 20/20、`pnpm lint` 0 告警、`pnpm perf:ci` 15/15 预算全过、`pnpm desktop:dist -- --dir` + `pnpm desktop:smoke` 与 `../BetterMe.app` SHA-256 原子同步全部通过。

## Gemini 4 Neon Agent 团队编排配置（`@0xMovez` 8 步方案） · 2026-12-03

- [x] **安装并验证 `gemini-api` CLI（Step 06）**：安装 `gemini-api v0.5.1` 至 `~/.local/bin/gemini-api`，保留订阅 / Orchestrator 默认配置并通过 `--dry-run` 校验。
- [x] **补齐全局模型与思考档位规则（Step 02 / 04 / 05）**：在 `~/.gemini/config/rules/model-routing.md` 新增 `Orchestrator · Gemini 4 Neon High`、`medium/high/xhigh` 档位约束与 `/swarm` 异构 `@verifier` 编排规则。
- [x] **部署 4 类定制子代理（Step 03 / 08）**：在 `.agents/agents/` 与 `~/.gemini/config/agents/` 建立 `verifier.md`、`planner.md`、`implementer.md`、`motion-designer.md`。
- [x] **升级 `AGENTS.md` 与 `neon-team-playbook` 技能（Step 03 / 04 / 06 / 07 / 08）**：升级仓库 `AGENTS.md` 与 `~/.codex/AGENTS.md`，并在 `.agents/skills/neon-team-playbook/SKILL.md` 与 `~/.gemini/config/skills/neon-team-playbook/SKILL.md` 沉淀 9 条模板提示词、CLI 食谱与 ADK 2.0 `Workflow` 样板。

## 全栈第三轮性能优化（Atlas 交互、HUD 窗口化、后端遥测与 SQLite 降耗） · 2026-12-03

- [x] **地图交互零样式失效（`map-performance.ts` / `MapLibrePrototype.tsx`）**：原位改写坐标 HUD `Text.data`、`moveend` 结算 `ScaleControl` 与 `ResizeObserver` 缓存尺寸，10s 交互实测长任务 `68 -> 8`、TBT `797ms -> 62ms`、FPS `41.2 -> 56.3`、P95 帧时 `66.6ms -> 16.8ms`。
- [x] **Atlas O(1) 索引、INP 降耗与内存控制**：新增 `dataset-index.ts`（按 `revision` + 表长惰性 `WeakMap` 索引）并在 `AtlasWorkspace.tsx`、`use-atlas-commute-housing.ts`、`AtlasJobDetail.tsx`、`AtlasJobDetailPane.tsx`、`AtlasDetailLocations.tsx`、`client.ts` 复用；`use-atlas-job-evidence.ts` 提供单岗 `detailData`；`presentation.ts` 增加带观测签名失效的 `itemCache`；`AtlasWorkspace.tsx` 修复 StrictMode `devBootstrapAbort` 阻塞、`displayFrame` 防相机跳变、离散筛选 0ms 直发与页脚高度占位防抖；`compute-client/worker` 增加 90k 行快照驱逐；`system-status-client.ts` 增加 `sanitizePricing` FNV-1a 指纹缓存。Playwright 实测：`chip 在华外企` INP `600ms -> 288ms`，`chip off` `288ms -> 192ms`，`job card` `336ms/256ms -> 328ms/232ms`，`clear search` `200ms -> 160ms`，HUD 下 `JS Heap 97.9–106.4MB`。
- [x] **HUD 滑动窗口与 Electron 兜底 LCP（`perf-monitor.ts` / `PerfMonitorOverlay.tsx`）**：长任务与 TBT 改为 60s 滑动窗口、排除 `.bm-perf-hud` 自偏移 CLS、1000ms 节流 FPS 通知，并补齐 `show: false` 隐身启动在 `visibilitychange` 时的兜底 LCP 记录。
- [x] **后端事件循环、身份目录 SWR 与 SQLite 只读快照缓存（`agent-host` / `job-service`）**：`telemetry.ts` 扣除 20ms 定时器分辨率基底并切至 60s 窗口（实测 `eventLoop P50 22.04ms -> 1.09ms`）；`social-login.ts` 启用带序列号单调保护的 SWR（`GET /api/v1/agent/identity/providers` P50 `302.71ms -> 3ms`）；`account-dispatch.ts` 引入 `readTransaction` + `PRAGMA data_version` 快照缓存；`pricing/http.ts` 将后台刷新延后至 `setImmediate`。
- [x] **回归测试、性能门禁与双端原子同步**：补充 `dataset-index` / `createAtlasListingPresenter` / `hidden-boot LCP` / `AccountModelBudget.snapshot` 缓存与地图性能回归测试；`perf:guard`（0 违规 / 1,306 文件）、`pnpm typecheck`（20/20）、`pnpm lint`（0 告警）、Web 受影响测试全绿、后端（42/42）、Desktop（43/43）、`pnpm build`（11/11）、`pnpm perf:ci`（15/15 预算全过）、`pnpm desktop:build`、`pnpm desktop:dist -- --dir`、`pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`, `code: 0`）与 `../BetterMe.app` SHA-256（`fe553e4126fc105b49a20be8ab95da8af91272d3676b99bd07c53fd3f5e61893`）校验全部通过。

## 全站 10 大界面域移动端与平板响应式适配（`/swarm` + 两轮 Playwright QA） · 2026-12-02

- [x] **全局 OS 外壳、Auth/Login、Dock、MenuBar、灵动岛、系统设置与弹层（`shell-mobile`）**：升级 `global-mobile.css`、`desktop.css`、`dynamic-island.css`、`app-menu.css`、`windowed-launchpad.css`、`identity.css`、`login-global.css`、`first-run-guide.css`、`DesktopDock.tsx`、`DesktopSettings.tsx`、`AiConfigModal.tsx`、`MicroAppPermissionModal.tsx`、`SandboxedAppHost.tsx`、`StarPrompterHudOverlay.tsx` 等，确保 `375/390/430/768` 下 0 水平溢出、触控 Dock 永不离屏且全 9 应用 + Agent 可横滑触达、`DesktopSettings` 移动端分类↔详情双页流畅切换、`16px` 防缩放与 `44px` 触控热区。
- [x] **简历工作室、Agent 侧栏/工作台与自动化工坊（`resume-agent-mobile`）**：升级 `studio-workbench.css`、`preview-toolbar.css`、`resume-design.css`、`agent-sidebar.css`、`agent-companion.css`、`autopilot-studio.css`、`sandbox-coding-lab.css` 等，修复 `AgentSidebar` 全屏边距、双行作曲器、自动化工坊 `#09` 能力流程行长命令签名折行及 `#20` `QuickJS 实验台` 底部 Dock 安全留白。
- [x] **五大二级工作台（`hubs-atlas-mobile`）**：完成岗位地图（含 `AtlasCommuteHousingPanel` 通勤/租房透镜与不重叠 HUD）、机会库横滑看板、今日中枢、成长与模拟面试及知识中心的 `375/390/768` 双主题响应式适配，保持 `>= 1080px` 桌面布局零回归。
- [x] **两轮实机 Playwright QA、回归测试与双端原子同步（`browser-qa` & `gatekeeper`）**：完成全站 10 界面域 × 4 视口 × 亮暗双主题 **275/275** DOM 几何与视觉复验（0 水平溢出、0 控件重叠、0 `pageerror`）；新增 `apps/web/tests/global-mobile-adaptation.test.tsx`（5/5），Web 回归 **55/55 PASS**、`pnpm test:desktop` **40/40 PASS**、`pnpm typecheck` **20/20 PASS**、`pnpm lint` **0 告警**、`pnpm build` + `pnpm desktop:build` + `pnpm desktop:dist -- --dir`（`1.5.0`）、严格 `codesign`、`pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`, `code: 0`）与 `../BetterMe.app` 原子同步及 `app.asar` 逐字节校验全部通过。

## 自动化工坊（Autopilot Studio）与 #20 沙箱应用工坊原位深度升级 · 2026-12-01 – 2026-12-02

- [x] **自动化工坊多尺寸容器查询精修与全局移动端适配**：在 `AutopilotStudioWorkspace.tsx`、`BlueprintMicroChamber.tsx`、`autopilot-studio.css` 落地 `studio/console` 双容器查询（彻底修复分屏窄窗控制台顶栏按钮碰撞与外环底部裁切）及 `<= 819px` 20 卡横滑蓝图带 + 全高控制台，补全 `autopilot-stage-projector.ts` 中文流程回退；更新 `index.html` 安全区视口并新增 `apps/web/src/styles/global-mobile.css` 统一落地全站移动端适配（9 应用可滑 iOS Dock、全屏移动应用帧、iOS 16px 防缩放、HUD/弹窗安全区与全工作台单列防溢出），50/50 回归、`typecheck` 20/20、ESLint 0 告警、双端打包冒烟与 `../BetterMe.app` 同步全绿。
- [x] **自动化工坊 UI 像素级精致化精修**：在 `AutopilotStudioWorkspace.tsx` 与 `autopilot-studio.css` 落地严格单行顶栏、控制台顶栏 Agent 胶囊零折行、双行紧凑驾驶舱状态条（消除首屏空状态截断）、外环/聚焦/主台三层景深、macOS Sequoia 分段控件、中文无衬线+数字等宽排印纪律、柔和底纹网格及底栏防截断与萌宠避让（8/8 回归、`typecheck` 20/20、ESLint 0 告警、双端重打包冒烟与 `../BetterMe.app` 同步通过）。
- [x] **20 卡全量专属微蓝图、目标岗位粒度状态灯与 `#06/#18` 内联操作舱**：重构 `BlueprintMicroChamber.tsx`（左右分轨零叠字 + 补齐全部 19 种语义 SVG 微蓝图）；升级 `autopilot-stage-projector.ts`（`scanAndSanitizeJdText` 纯本地注入/零宽扫描、按目标岗位及采集渠道 `#03/#04/#05` 独立点亮状态灯）；新增 `AutopilotInlinePanels.tsx` 并在 `AutopilotStudioWorkspace.tsx` 挂载 `#06 JD Guard` 净化台与 `#18 STAR 对练` 双语演练舱（8/8 单测、`typecheck` 20/20、ESLint 0 告警、双端重打包与 `../BetterMe.app` 同步通过）。
- [x] **项目级动态 Agent 身份适配（消除硬编码/默认误显 `Claude Code`）**：新增 `apps/web/src/components/autopilot/autopilot-agent-resolver.ts`，在 `App.tsx` 透传 `llmConfig` 并在 `AutopilotStudioWorkspace.tsx` 与 `AgentBrandIcon.tsx` 对齐 `useAgentRouting()`（统一 CLI 底座）、`useBetterMeAgent()`（ChatGPT 套餐共享）与 `llmConfig`（Gemini / DeepSeek / OpenAI / Claude / Ollama 等配置模型，未配置时诚实显示 `BetterMe Agent`），同步更新 `#01` 外环卡、控制台顶栏/底栏、底部 Dock 与 `#01` 检视卡及多来源单测（7/7 PASS），并完成双端重打包与 `../BetterMe.app` 同步。
- [x] **统一算薪经济学引擎与 4 款受审微应用真核升级**：新增 `apps/web/src/lib/compensation-economics.ts`（完整中国 7 级综合所得个税、多城市五险一金预设、年终奖单独/并入计税自动寻优与跳档盲区告警、外企 RSU/ESPP/Sign-on 与创业 ESOP 双模税后折算、扣租+通勤真实净时薪）；升级 `sandbox-build-client.ts` 四款受审微应用（`offer-backcheck-radar` v1.1.0、`star-prompter` v1.2.0 清除虚构 RCS 故事并绑定真实 `FactBase`、`tax-fund-calculator` v1.1.0、`equity-options-calculator` v1.1.0）并在 `apps/agent-host/src/sandbox/build-service.ts` 固定对应 SHA-256 清单哈希。
- [x] **沙箱授权记录选择桥、人工确认决策回写与双端 STAR HUD 联动**：扩展 `micro-app-registry.ts`（`verified_star_cards` 作用域、`authorizedRecordIds` 持久化、机会库外企信号与候选房租投影、双语 `FactBase` STAR 卡零编造投影）与 `sandbox-offer-projection.ts`；升级 `MicroAppPermissionModal.tsx` 与 `SandboxedAppHost.tsx` 支持按记录显式勾选授权及带本人确认栏的机会库谈判备忘回写；修复 `DesktopShell.tsx` 沙箱宿主断管；打通 `apps/desktop/src/main/hud-window.ts` + `preload/index.ts` + `star-hud-bridge.ts` + `StarPrompterHudOverlay.tsx` 双端置顶提词 HUD（`⌘+Shift+H` 显隐与退出擦除）。
- [x] **外环 6×6 原位精修、诚实四态灯与全节点真数据切片**：新增 `autopilot-stage-projector.ts`；优化 `AutopilotStudioWorkspace.tsx`、`BlueprintMicroChamber.tsx`、`AutopilotNodeInspector.tsx`、`SandboxCodingLab.tsx` 与 `autopilot-studio.css`（消除 `20 沙..` 外环标题截断、四态诚实指示灯替代假 `✓`、仅激活卡片运行 SVG 动效、`conveyorShiftMode` 默认关闭、中央舱 `⤢` 临时展开、`#20` `2×2` 微应用舱与 `QuickJS 实验台` 双模切换 + 3 套合成求职算例、`#19` 7 级多城算薪器）。
- [x] **全量验证与双端原子同步**：新增 `apps/web/tests/autopilot-sandbox-upgrade.test.tsx`（4/4 PASS），连同沙箱构建/投影/桌面/工作台回归共 **108/108 PASS**；全仓 `pnpm typecheck` 20/20、`pnpm lint` 及桌面变更文件 ESLint 0 告警、`pnpm build` 11/11、`pnpm desktop:build`、`pnpm desktop:dist -- --dir`、严格 `codesign`、`pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`）与相邻 `../BetterMe.app` 原子同步全部通过（旧包备份于 `output/.app-backups/autopilot-upgrade-20261201/BetterMe.app`）。

## macOS Sequoia 桌面 OS、真机镜像与 `phone-use` 视觉岗位采集（`v1.5.0` 发布准备） · 2026-11-29

- [x] **macOS Sequoia 桌面 OS 视觉与交互重构**：上线 Sequoia 航拍动态壁纸、桌面小组件层、Windowed Launchpad、Genie 最小化动效、灵动岛实时定价同步与自由宽度 Agent 侧栏。
- [x] **真机镜像（iPhone Continuity + Android scrcpy）**：落地 macOS `iPhone 镜像` ScreenCaptureKit 窗口穿透与零焦点远程控制，以及 Android `adb + scrcpy` 实时视频流与触控键鼠控制。
- [x] **常驻 Apple Vision + OpenCV `phone-use` 视觉岗位采集**：通过常驻 Swift Apple Vision OCR（`.accurate`）与 OpenCV 守护进程实现约 708ms/屏热态识别，支持 BOSS直聘 / 51JOB / 猎聘 / LinkedIn / 智联招聘自主启动、严格只读列表/详情采集、人工接管门禁与可展开双栏岗位详情检视器。
- [x] **`v1.5.0` 推送前 CI、桌面单测与仓库卫生收口**：修复 `agent-host` 7 处 ESLint 告警、补齐 `apps/desktop/tests/lifecycle.test.cjs` 镜像桥接 VM 桩、清理残余安全保存临时文件并脱敏记忆库中的个人求职参数。

## 北极星对齐与求职冲刺启动 · 2026-11-28

- [x] 写入北极星与取舍：`docs/planning/north-star-2026-11-28.md`；同步 `projectbrief.md`、`docs/ROADMAP.md`、`CONTEXT.md`（满意标准 / 保底 Offer / 目标公司清单）与 `decisionLog.md`。
- [x] 切片 A1 初稿（私有）：`careerObjectives.md`（红线、加权满意项、保底定义、冲刺计划）、`targetCompanies.md`（分层目标公司清单与渠道）。
- [x] 本人确认核心求职条件并启动英语面试特训（个人城市、年限、薪资底线、英语准备与到岗节奏等具体细节仅保存于私有未入库文件 `careerObjectives.md`、`targetCompanies.md` 与 `englishInterviewSprint.md`，不进 Git）。
- [ ] 本人提供真实简历 / 工作与项目经历 → 沉淀私有 `factBase.md`，再定稿一页 ATS 英文简历与个人版 1 分钟英文自我介绍（坚持零虚构）。
- [ ] 逐家官网核实目标公司当前在招岗位并更新私有清单状态。
- [ ] 一周跑通后，把目标公司清单迁入机会库 / 关注公司（复用官方 ATS 适配器）。
- [ ] 切片 B1：每日成长循环。

## `/swarm` 全站实机侧边浏览器 QA 巡检与 Batch 1–4 修复同步 · 2026-11-28

- [x] **Batch 1（Shell / 登录 / 简历 / 机会 / 成长 / 知识中心 / Agent）**：修复登录页移动端滚动锁死、暗黑模式缺失覆盖、`VersionHistoryPanel` / `MockInterviewPanel` 语义 Token 化、`DesktopWindow` 捕获期 Escape / 浮层边界 / 英文标签 / 固定侧边 Dock 留空、`FactEditor` 删除清理与英文项目名编辑、`ContinuityHomeWorkspace` 未截断待跟进计数、`OpportunityWorkspace` 3D 卡片切换与 Atelier Light 对比度、`KnowledgeHubWorkspace` 移除前确认（`useConfirmOrFallback`）及 `AgentSidebar` / `JdMatchDrawer` / `JobSearchConversation` IME 与安全链接加固。
- [x] **Batch 2（Atlas Core / 通勤 / 租房 / 生活微环境）**：修复 `countryName("unknown")` 崩溃、外企国家子胶囊、无锚点距离筛选守卫、`清空勾选`、Modal 堆叠与捕获期 Escape 顺序、MapLibre 主题与图层标签同步、Cesium 3D 锚点/等时圈/点选对齐、`/api/network/living-amenities?refresh=1` 强制刷新、`pickingMode` 异步逆地理竞态防护及 `/api/network/amap-key` 状态预热。
- [x] **Batch 3 & Batch 4（实机侧边浏览器暴露的布局、网关与像素缺陷）**：修复 `.atlas-ch-panel` Flex 挤压至 `25px` 的 P0 缺陷、`.atlas-spatial-lens-bar` 顶部 4px 裁切、地图右下角图层/缩放 HUD 与 MapLibre 导航控件间距、`POST /api/network/commute-routes` 跨城 `ZodError` `HTTP 400` 与回环别名（`MAX_DAILY_COMMUTE_STRAIGHT_KM = 150` + 跨城「跨城免算」徽章 + 房源矩阵本地优先/跨城「跨城/—」与表头防裁切）、全库 `≤30m/45m/60m` 通勤筛选与计数同步、`FactEditor` 亮色计数徽章、`DesktopShell` 顶栏防泄露与 `mainHidden` 复位、灵动岛/Resume 顶栏/`换宠`/系统设置 `⌘K` 与窄屏入口、`SelectMenu` 视口上翻、机会看板全宽与全局冲突 Toast。
- [x] **双端全量验证与同步**：`pnpm typecheck` 20/20、变更文件 `eslint --max-warnings 0` 0 告警、受影响单测与新增跨城/回环回归测试全绿、双实机侧边浏览器两轮回归（Shell/Resume/Settings/Opportunities **8/8** + Atlas/Commute/Housing **5/5** + 4 项像素复验全过，0 控制台错误）、`pnpm build` 11/11、`pnpm test:desktop` 34/34、`pnpm desktop:dist -- --dir`、严格 `codesign`、`pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`）及 `../BetterMe.app` 原子同步全部通过（旧包备份于 `output/.app-backups/browser-qa-fixes-20261128/BetterMe.app`）。

## 外企全链路求职优化（P0–P3） · 2026-11-28

- [x] **P0 在华外企识别与专属视图**：备份本机 `jobs.sqlite` 至 `output/.app-backups/jobs-sqlite-pre-mnc-controllers-20261128.sqlite`，通过官方 `/api/v1/companies/controllers/preview → confirm` 写入 104 家外企可审计控股方记录（72/72 公开证据页 HTTP 200 实测，0 失败，`revision 7256`），已核实外企由 `326 → 430` 家、外企岗位由 `1,179 → 2,373` 岗（在华外企 `293 → 490` 岗）；前端上线「外企视角」（在华外企 / 可远程 APAC / 海外岗位）与美企/欧企/日韩/港新台子筛选，修复点选国家后胶囊消失问题。
- [x] **P1 在华外企官网直招精选包**：联网实测后在 `config/sources/catalog.json` 汇集 15 家确有中国/Remote-APAC 岗位的官网源（SmartRecruiters CN 6 家 + Greenhouse 9 家）；在 `SourceCatalogPanel.tsx` / `AtlasSourcesPanel.tsx` 新增「在华外企精选」分组、一键「安装整包」（默认上海/北京/深圳/苏州/杭州/成都/Remote-APAC 本地范围）与单源启停开关（20/20 PASS）。
- [x] **P2 外企决策信号（JD 原文提取与筛选）**：新增 `packages/opportunities/src/foreign-signals.ts` 并接入 `query.ts` / `query-index.ts` / `query-output.ts`（惰性 `WeakMap` 缓存与零编造否定/产品/客户句防护），提取正编/外包、混合办公天数、英文工作环境、研发中心/全球支持/区域销售及原文摘录；全库实测 2,364 岗命中明确原文信号；卡片徽章、详情原文摘录与快捷筛选全部接通（64/64 + 126/126 PASS）。
- [x] **P3 外企投递闭环（英文 ATS 简历模式 + 英文模拟面试）**：`ResumeViewSchema` 新增可选 `resumePreset: "ats-en"`，顶栏与设计面板支持一键切换并可还原、缺英文时直达防编造翻译弹窗、预览内置 `AtsEnglishChecklist.tsx`（94/94 PASS）；模拟面试新增向后兼容 `interviewLanguage`（`zh`/`en`）与 `interviewTrack`（`technical`/`behavioral`/`mixed`），非默认模式独立指纹与幂等键、英文 STAR 行为面与英文回执保持逐字引用/防编造校验并打通训练营英文复练（后端+评测门禁 21/21、前端 22/22 PASS）。
- [x] **全仓验证与双端交付**：`pnpm lint` 0 告警、`pnpm typecheck` 20/20、`pnpm test:desktop` 34/34、`pnpm desktop:build`、`pnpm desktop:dist -- --dir`、`app.asar` 逐字节校验、严格 `codesign`、`pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`）与相邻 `../BetterMe.app` 原子同步全部通过（旧包备份于 `output/.app-backups/mnc-fullchain-20261128/BetterMe.app`）。

## 岗位地图通勤方式、等时圈、黄金居住圈与租房对比模块 · 2026-11-28

- [x] **通勤与租房纯领域引擎（`@better-me/opportunities`）**：在 `packages/opportunities/src/commute-housing.ts` 实现 `wgs84ToGcj02` / `gcj02ToWgs84Coord`、`quantizeOriginGrid100m`、国内核心城市地铁枢纽拓扑与 L1 离线估算 `evaluateLocationCommuteL1` / `evaluateJobCommute`（严格隔离城市质心与远程岗位）、地铁走廊拉伸等时圈 `buildCommuteIsochroneGeoJson`、多目标黄金居住圈 `computeHousingSweetSpots`、房源剪藏文案解析 `parseHousingClipText` 及 Offer 扣租可支配净值/有效时薪模型 `evaluateWorklifeEconomics`（`commute-housing.test.ts` 6/6 PASS）。
- [x] **双模通勤路由与生活微环境网关（Web + Desktop 共用）**：新增 `apps/web/server/commute-router.ts`（高德路径规划 + 5 分钟失效 Key 熔断 + OSRM 公开路网限速校准 + L1 离线地铁/曲折系数兜底 + 7 天 `0600` 100m 网格缓存）与 `apps/web/server/living-amenities.ts`（Overpass 周边交通/餐饮/商超/公园健身/医疗计数 + 220m 内高架/铁路/变电站/施工客观距离提示），挂载至 `network-proxy.ts`（`commute-and-amenities-server.test.ts` 5/5 PASS）。
- [x] **MapLibre & Cesium 空间图层渲染**：新增 `commute-housing-layers.ts` 并在 `MapLibrePrototype.tsx` 与 `cesium-runtime.ts` 接入等时圈色带、实虚分色通勤路线与换乘站点、黄金居住圈高亮环、私有锚点与状态分色候选房源标记及地图点击坐标拾取（`atlas-commute-housing-layers.test.ts` 6/6 PASS、`atlas-map-renderer.test.tsx` 12/12 PASS、`atlas-cesium-runtime.test.ts` 6/6 PASS）。
- [x] **三透镜交互工作台与岗位详情联动**：新增 `commute-housing-storage.ts`（账号隔离 `privateStorage` 持久化并无损迁移旧 `better-me:atlas-anchor:v1`）、`AtlasCommuteHousingPanel.tsx`、`AtlasLivingEnvCard.tsx` 与 `use-atlas-commute-housing.ts`，接入 `AtlasWorkspace.tsx`、`AtlasJobDetail.tsx`、`AtlasJobCardContent.tsx` 与 `card-badges.ts`（`atlas-commute-housing-ui.test.tsx` 6/6 PASS）。
- [x] **全量验证与双端交付**：全仓 `pnpm typecheck` 20/20、17 个新增/变更源码文件 ESLint 0 告警、9 组地图与网关回归测试 161/161 PASS、`pnpm test:desktop` 34/34 PASS、`pnpm build` 11/11、`pnpm desktop:build`、`pnpm desktop:dist -- --dir`、严格 `codesign`、`pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`）及 `../BetterMe.app` 原子同步全部通过（旧包备份于 `output/.app-backups/commute-housing-20261128/BetterMe.app`）。

## 岗位地图第二轮实景地址扩容与反查防误配加固 · 2026-11-28

- [x] **反查与同企复用防误配加固**：在 `apps/web/server/office-reverse-lookup.ts` 新增 `isAnonymousCompanyPlaceholder`（猎头匿名代称跳过 POI/网页/同企复用，保留 JD 显式街址）、过滤 `map-poi` 中的零售/交通/充电站/银行等非办公类 OSM POI，并在 `buildOsmSearchQueries` 保留括号内园区/基地名；在 `apps/web/src/components/atlas/reverse-office-lookup.ts` 同步拦截匿名公司复用；修复 `apps/job-service/src/background-enrichment.ts` 正则冗余转义；在 `apps/web/tests/atlas-office-reverse-lookup.test.ts` 补齐对应回归测试。
- [x] **实景多轮地址核验与全量人工复核**：执行同企同城复用、JD 原文街道核验与 OSM Nominatim Top 150 具名企业集群严格实体核验，逐组审核全部 71 组新增记录并撤销唯一 1 处误配（`申美信息` → `申美饮料食品有限公司`，3 岗），地图有效展示办公点由 `56 点 / 371 岗`（最初 `20 点 / 227 岗`）提升至 **65 个真实坐标点 / 789 岗**（`revision 6414`），其余 433 条历史多园区/未证实记录继续隔离。
- [x] **磁盘空间清理与双端全量验证同步**：按用户确认清理 `output/.app-backups/` 中较早历史打包备份（保留最近 2 份 `BetterMe.app` 与 `jobs-sqlite-pre-repair-20261127.sqlite`）；通过专项单测 34/34、`pnpm test:desktop` 34/34、`pnpm lint` 0 告警、`pnpm typecheck` 20/20、`pnpm desktop:build`、`pnpm desktop:dist -- --dir`、严格 `codesign`、`pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`）及 `../BetterMe.app` 原子同步（备份于 `output/.app-backups/address-enrichment-round2-20261128/BetterMe.app`）。

## 岗位地图地址反查分批自动化、猎聘地点补提与历史坐标核验 · 2026-11-28

- [x] **反查引擎与可控分批自动标注（Web + Desktop 共用）**：在 `office-reverse-lookup.ts` 新增 `buildOsmSearchQueries` 中文楼宇/路牌分词、高德无效 Key（`10001`/`10009`）5 分钟熔断缓存、`amapInvalid` 透传、同批去重合并与 50 条批上限；在 `reverse-office-lookup.ts` 增强 `collectKnownCompanyOffices` 品牌名归一复用；在 `AtlasAddressEnrichment.tsx`、`AtlasJobDetailPane.tsx` 与 `AtlasWorkspace.tsx` 落地最多 200 岗连续分批流式反查、实时进度条、暂停保留、高置信自动标注与「仅选高置信」筛选。
- [x] **猎聘标题地点提取修复**：更新 `packages/source-adapters/src/disclosed-card-fields.ts` 与 `apps/web/server/jd-live-search-cards.ts`，支持在 `locationText` 缺失时安全提取标题 `【城市】`/`【城市-区】` 并过滤非地名标签。
- [x] **本机岗位库备份与官方 API 审计修复**：先备份 `jobs.sqlite` 至 `output/.app-backups/jobs-sqlite-pre-repair-20261127.sqlite`，经本机 `job-service` 认证接口清零 17 条跨城误标（`17 → 0`）、补回 751 条猎聘 0 地点岗位（`761 → 10`）、通过真实 OSM Photon/Nominatim 交叉核验解除 78 处真实办公楼/园区（146 岗）的历史隔离（397 条多园区猜测继续隔离），地图活跃办公点由 `20 点 / 227 岗` 升至 `56 点 / 371 岗`（`revision 5736`）。
- [x] **测试、构建与双端同步**：专项测试 79/79、`pnpm test:desktop` 34/34、`pnpm lint` 0 告警、`pnpm typecheck` 20/20、`pnpm desktop:build`、`pnpm desktop:dist -- --dir`、严格 `codesign`、`pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`）与相邻 `../BetterMe.app` 原子同步全部通过（旧包备份于 `output/.app-backups/address-pipeline-fix-20261127/BetterMe.app`）。

## 岗位地图沿海滩涂图层序/样式与卫星实景 z12+ 白屏修复 · 2026-11-27

- [x] **根因定位**：对照 Esri 卫星实景、OSM 瓦片与 `openmaptiles` 矢量要素确认南汇东滩右上角为真实潮间带滩涂湿地；定位注入底层 `underlayLayers` 误插在 `basemap:water` 之后导致湿地覆盖海面与公园湖泊，且 `"wetland"` 混入草地亮绿；同时复现卫星模式 `TERRAIN_DEM_TILES` `{z}/{y}/{x}` 坐标颠倒 + 俯视 `pitch=0` 下启用 `setTerrain` 触发 MapLibre `farZ` 视锥裁剪导致 `z12+` 地图全白。
- [x] **修复与回归测试**：在 `maplibre-styles.ts` 修正 `TERRAIN_DEM_TILES` 为 `{z}/{x}/{y}.png`；在 `MapLibrePrototype.tsx` 调整 `underlayLayers` 插至 `basemap:water` 之前、拆分 `basemap:inject:landcover-wetland` 与程序化 `atlas:wetland-hatch-light/dark` 滩涂纹理、独立 `basemap:hillshade-dem` 源并约束 `setTerrain` 仅在 `pitch > 1` 启用（配合 `pitchend` 同步）；在 `atlas-map-renderer.test.tsx` 补齐图层序、DEM URL 与俯仰地形回归测试（18/18 PASS）。
- [x] **双端验证与同步**：`pnpm test:desktop` 34/34、`pnpm lint` 0 告警、`pnpm typecheck` 20/20、Chromium 街区/暗色/卫星 `z9.5→13.5` 实机复验、`pnpm desktop:build`、`pnpm desktop:dist -- --dir`、严格 `codesign`、`pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`）与相邻 `../BetterMe.app` 原子同步全部通过（旧包备份于 `output/.app-backups/map-wetland-dem-fix-20261127/BetterMe.app`）。

## 全仓架构梳理、100% 逐行审查（Claude 终审）、实机 UI 巡检与第二轮性能优化 · 2026-11-27

- [x] **100% 逐行代码审查与 Claude 终审**：建立 2,217 个源码/配置/脚本/测试文件（408,069 行）零重叠 8 路分片清单并 100.00% 通过校验，经多 Agent 交叉质询与 Claude Opus 终审输出架构蓝图与分级审查裁决（P0=2, P1=376, P2=1,350, P3=785）。
- [x] **前端实机 UI 巡检**：隔离环境启动三服务并在亮/暗主题 × `1440×900` / `1024×768` / `390×844` 视口实测 8 大界面域，采集 50+ 整窗截图并定位 24 项布局/样式/动画/交互/网络问题根因。
- [x] **第二轮全栈性能优化与独立复验（44 文件）**：打包成品 `BetterMe.app` 冷启动 `p50` 12,424.5→1,848.5 ms（6.72×，`p95` 13.64×），`SnapshotStore.readTextFile ×20` 127.13→1.92 ms（66.25×），`AgentTaskKernel.listTasks(32)` 63.34→2.81 ms（22.54×），`IdentityService.authenticate ×20` 4.10→0.33 ms（12.34×），`reverseLookupJobOfficesBatch` 23.04→2.45 ms（9.42×），`taskContext(40)` 11.50→1.27 ms（9.09×），Atlas 200 卡片徽章 27.25→3.71 ms（7.36×），`jobs.read-detail` 11.75→2.12 ms（5.54×），前端登录后同步包减少 505.9 KB（`App-*.js` -26.2%），消除 SQLite 全表扫描/临时 B-Tree 与 60fps 空转/同步回流；经 `perf-verifier` 两轮逐行审计、防回滚污染/防哈希绕过复测、`typecheck` 20/20、`lint` 0 告警、桌面 34/34、`job-service` 393/393、双端打包签名冒烟与 `../BetterMe.app` 逐字节同步验证通过。
- [x] **全仓审查缺陷与前端 21 项 UI 问题并行修复及四轮双端复验（2026-11-27）**：完成 P0-1（内置 IdP 禁接管与防 `subject` 注入）、P0-2（OIDC 网关会话鉴权与服务端 Token/`X-BetterMe-Owner` 注入）、S1–S16/T7–T8（受控出境、浏览器隔离、Broker 集中授权、单次云同意绑定任务与脚本脱敏）、D1–D15/A1–A8/S13–S14/T2–T3/T9（统一 `@better-me/core/grounding`、双语写回隔离、`safeHref()`、岗位库多租户 `owner_id`/中文 Bigram FTS5/Worker 自愈/薪资 `"元"` 换算、桌面与 core `.test.ts` 接入主测试矩阵）及全部 21 项剩余 UI 缺陷修复；实机 Chromium 四轮视觉复验 **24/24 PASS（0 `pageerror`）**，`pnpm build` 11/11、`pnpm typecheck` 20/20、`pnpm lint` 0 警告、`pnpm test:desktop` 34/34、受影响回归 2,600+ 项全绿、性能无回退、`BetterMe.app` 严格签名冒烟与逐字节同步全部通过。
- [ ] 可选后续：将 `scripts/clean-and-sync-real-atlas.ts` 与 `scripts/test-jd-alignment-zhanghaidong.mjs` 的旧 Git 历史提交执行历史重写并轮换曾暴露的高德 Key；以及按需把 `tests/**` 纳入独立 `tsconfig.test.json` CI 门禁。

## 面向 Personal Career & Growth OS 的深模块与信息架构升级 · 2026-11-26

- [x] **基线保护**：使用 APFS Copy-on-Write 与 SHA-256 清单将工作树（`HEAD` + `tracked.patch` + 96 个未跟踪文件）及两处 `BetterMe.app` 完整备份至 `output/.git-sync-backups/pre-os-upgrade-20261126` 与 `output/.app-backups/pre-os-upgrade-20261126`。
- [x] **后端内核与 HTTP 路由拆解**：从 `service.ts` 抽离 `inventory-executor.ts`、`conversation-executor.ts`、`project-executor.ts`、`career-tailor-executor.ts`；从 `server.ts` 抽离 `identity/http.ts`、`pricing/http.ts`、`job-search/http.ts`、`runs/legacy-http.ts`；补齐 `evals/graders/semantic-gate.ts` 联合类型收窄，100/100 核心任务单测通过。
- [x] **前端深模块收敛**：升级 `agent-task-transport.ts` 统一 7 个任务客户端的 SHA-256 幂等摘要、归属校验列表与可取消轮询；新增 `shell-bus.ts` 类型化桌面事件总线；抽离 `ResumeThemeStyles.tsx` 按需加载扩展模板 CSS；拆解 `App.tsx` 为 `use-resume-document-controller.ts`、`use-career-task-bridge.ts`、`command-palette-items.tsx`、`GlobalWorkspaceOverlays.tsx` 与 `ResumeStudioHeader.tsx`。
- [x] **面试靶向训练闭环与知识中心**：扩展 `@better-me/agent-contracts` `TrainingMockInterviewRefSchema` / `TrainingMockInterviewSourceSchema`，在 `TrainingKits` 与 `server.ts` 实现基于已完成 `mock_interview` 回执的权威核验与版本签名绑定，在 `MockInterviewPanel.tsx` 增加逐题原答诊断卡与「用这条原答练一次」直达 `GrowthWorkspace` → `TrainingKitPanel`；新增 `KnowledgeHubWorkspace.tsx` 统一管理账号取证来源库与精选参考资料。
- [x] **今日中枢与桌面级导航升级**：新增零自动模型调用的 `ContinuityHomeWorkspace.tsx`（资产就绪度、待续接任务/到期复测/在跟进岗位队列、四大飞轮卡片）；扩展 `workspace-navigation.ts`、`DesktopDock.tsx`、`DesktopAppMenu.tsx`、`DesktopShell.tsx` 支持 `home` 与 `growth` 一级工作台；收敛简历顶栏次级动作至「工具箱」菜单。
- [x] **全量验证与双端交付**：`pnpm typecheck` 20/20、`pnpm lint` 0 告警、新增 `training-mock-interview-bridge.test.ts` 与 `os-continuity-and-hub.test.tsx` 及桌面/UI 回归测试全部通过，`pnpm desktop:build`、`pnpm desktop:dist -- --dir`、严格签名、`pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`）与 `../BetterMe.app` 同步完成。

## 地图优化与办公地址反查模块二次核查与补强 · 2026-11-26

- [x] 对照说明逐项复核源码与构建产物（`building-3d-worker-*.js` 独立打包、桌面端 `server.mjs` 反查路由挂载）、3D 交互 LOD、GPU 城市参考图层、反查四级引擎与前后端闭环。
- [x] 定位并补强 6 处边界细节：① 轻量 `browseSnapshot` 下通过 `buildReverseLookupInputWithEvidence` 自动按需读取 `/api/v1/atlas/detail` 完整 JD 正文；② `MapLibrePrototype.tsx` 增加 `wheelSettleTimer` 防止极限缩放挡位滚轮后 3D 阴影停留在交互态；③ `AtlasWorkspace.tsx` 对 `handleSearchNearbyCompanyJobs` 补齐 `useCallback`；④ `office-reverse-lookup.ts` 对齐桌面端 `BETTERME_DESKTOP_DATA/jobs` 并以 `0700`/`0600` 权限建目录写缓存；⑤ `resolveAmapApiKey` 在指定 `dataDirectory` 时严格隔离不回退串读主目录旧 Key；⑥ `AtlasAddressEnrichment.tsx` 改为 `${jobId}:${locationId}` 独立行键支持一岗多待查地点，`confirmReversedOfficeCandidate` 对齐跨地区 `countryCode`。
- [x] 新增真实 loopback `job-service` 端到端集成测试，70/70 相关测试、34/34 桌面测试、变更源码 ESLint、`web`/`job-service` 严格 TypeScript、`vite build`、`BetterMe.app` 隔离冒烟及相邻包签名同步全部通过。

## 全栈性能深度审计与优化 · 2026-11-26

- [x] 通过多路只读研究子代理完成全仓 4 大域性能瓶颈审计，建立 16 项可复现后端/算法基准 + 前端首屏产物基线（首屏急切加载 2,526.6 KB，`App-*.js` 725.8 KB）。
- [x] 批次 1（`@better-me/opportunities` & `@better-me/job-service`）：`tools.ts` 引入零分配 `validateJsonValue`、`executeSerialized` 与 `stripUndefinedProperties`；`query.ts` 预编译 `CompiledCandidate`、两阶段先精确后模糊评分、charCode 边界判定与复用 `Int32Array` 编辑距离；`browse.ts` 按需缓存 `DetailIndex`；`background-enrichment.ts` 与 `repository.ts` 新增 `createBackgroundEnrichmentIndex` 消除 `importSnapshot` 中 O(N²) 扫描，重写无 `Object.defineProperty` 规范 JSON 序列化，补齐 `nativePrepare` 兼容语句缓存与只读事务快照缓存；`location-catalog.ts` 对国家名按首词与首字符建索引，消除每次 250 条 Unicode 正则扫描。
- [x] 批次 2（`@better-me/core`、`@better-me/storage`、`@better-me/agent-host`）：`jd-decomposition.ts` 缓存技术词正则并提升内循环常量；`document-diff.ts` / `document-field-restore.ts` / `document-history.ts` 预构建实体查表并用 `structuredClone` 替代 JSON 往返；`career-studio/storage.ts`、`account-dispatch.ts`、`task-journal-store.ts`、`pricing/sqlite-store.ts` 增加索引与 `nativePrepare` 兼容语句缓存并消除 `StudioArtifactStore.list` N+1 查询；`evidence-broker.ts` 预计算行起点并二分查找；`evidence-vectors.ts` / `evidence-retrieval.ts` 增加 BMP 快速切片、IDF 缓存与句柄短路解析；`run-manager.ts` 增量累计输出字节并在落盘后回收终态运行缓冲；`project-context-compiler.ts` 预索引目录摘要。
- [x] 批次 3（`@better-me/agent-contracts` & `@better-me/web`）：新增 `@better-me/agent-contracts/social-login` 轻量子入口，在 `vite.config.ts` 归拢 `boot-runtime` chunk 并拆分 `skill-evidence-atlas.css` / 动态导入 `lib/recovery`，使 `index.html` 首屏急切加载资源从 **2,526.6 KB** 降至 **1,101.2 KB（-56.4%）**，`App-*.js` 从 **725.8 KB** 降至 **652.4 KB**；引入 `PreviewFollowChannel` 消除预览联动触发的 `App` 整树重渲染；`useDocumentUndo.ts` 合并窗口内跳过 `structuredClone`；`DesktopWindow.tsx` 改为 120ms 首帧节流持久化与释放落盘；`agent-routing.tsx` 加入状态等值门控与页面隐藏期暂停轮询；对 `FactEditor`、`ResumePreview`、`ResumeTemplate`、`TextFormattingField` 实施 `React.memo` 与派生计算缓存。
- [x] 批次 4（`@better-me/desktop`、`apps/web/server`、`@better-me/source-adapters`）：并行启动 Agent Host 与 Web 服务、释放 IPC 监听器、`recruitment-browser.ts` 采用 `webContentsId` 与主机 Set O(1) 查找；`runtime-gateway.ts` 缓存 `origin` 主机映射与 `realpath`、跳过 `GET/HEAD` 请求体缓冲；`company-intelligence.ts` 改为有界异步合并落盘；`source-adapters` 提升热路径正则/集合并实现单次 HTML AST 解析。
- [x] 基准与回归验证：`hasConflictingSourceCountry ×500` 313.5→10.6 ms（29.6×）、`UndoStack.record ×200` 23.3→0.3 ms（77.7×）、`jobs.browse-detail ×50` 68.6→10.4 ms（6.6×）、`alignJdWithResume ×50` 42.8→7.6 ms（5.6×）、`jobs.browse-query cold C#` 418.6→123.4 ms（3.4×）、`jobs.browse-query cold unfiltered` 311.8→137.5 ms（2.3×）、`jobs.browse cold` 647.4→396.7 ms（1.6×）、`rankEvidence` 124.4→79.6 ms（1.6×）、`repo.importSnapshot` 2,794.3→2,308.9 ms；全仓 `build` 11/11、`desktop:build` 11/11、`typecheck` 20/20、`lint` 0 告警、`test:desktop` 34/34、`test:resume-quality` 98/98、定向修复回归 62/62、`desktop:dist -- --dir`、`desktop:smoke`（`rendererMounted: true`、`recruitmentReady: true`）、严格签名与相邻 `../BetterMe.app` 原子同步均通过（旧包备份于 `output/.app-backups/perf-optimization-20261126-200125`）。

## 全栈审查四轨闭环修复与优化 · 2026-11-26

- [x] **Track A (`packages/core`, `packages/storage` & 静态质量)**：修复 `packages/opportunities/src/query-index.ts` `prefer-const`，确认 `core`/`storage` 构建与全量测试通过。
- [x] **Track B (`packages/opportunities`, `packages/source-adapters`, `apps/job-service`)**：修正 `company-controllers-and-compensation-audit.test.ts` HTTP revocation 测试的 `local-http` actorScope 前置确认状态；修复 `application-runtime-worker.ts` 与 `http.ts` 中 `ToolErrorCode`/`SerializedToolResult` 类型错误。540 项相关测试、`eslint --max-warnings 0` 及包构建/类型检查通过。
- [x] **Track C (`apps/agent-host`)**：加固 `builtin-idp.ts`（64 KiB body 上限与 413、状态 Map TTL+容量上限、`betterme_builtin_idp_browser` HttpOnly/SameSite Cookie 隔离与防劫持 403）、`checkpointer.ts` 跨平台默认数据目录、`pricing/sync-service.ts` 前缀清洗、`credential-encryption.ts` `close` 事件收尾、`pdf2zh-engine.ts` 失败回滚准入、`ephemeral-clone.ts` 禁止 HTTP 重定向、`sources/http.ts` 解析后二次校验与 400/413 映射、`evals` SSRF 防护（400）/脱敏/每 Owner 单飞锁（429）/真实 `modelUsage` 派发（保留 Option A `case.cost` 及既有两项刻意安全引脚），以及 `run-manager.ts`/`server.ts` 退出排空与 JSON Body 错误映射；11 个测试集 81/81 全部通过且 `agent-host` 类型检查/ESLint 0 警告。
- [x] **Track D (`apps/web`, `apps/desktop`, `.command` 启动器)**：修复 `LoginGlobe.tsx` 首帧负时间戳 `IndexSizeError` 与 Canvas `save/restore` 平衡及拖拽角度保留、`interactive-portfolio-export.ts` 与 `AgentMarkdownRenderer.tsx` 不安全协议过滤、`DesktopShell.tsx`/`DesktopEvalSettings.tsx`/`DesktopSourcesSettings.tsx`/`AtlasWorkspace.tsx` 隐私存储与异常捕获、`VITE_STATIC_PREVIEW` 静态预览模式、App 撤销/重做与 `AutopilotStudioWorkspace.tsx` 非激活态快捷键/定时器隔离、Docker/Desktop 运行时 `/api/network/*` 路由、配置与空坐标检验对齐，以及 `apps/desktop` 内置运行器过滤、`siwc-crypto` IPC 守卫、`media` URL、`pdf-export` 与 Node v24 `.command` 启动器；同步兼容 `previewFollowChannel` 更新。
- [x] **全仓验证与双端交付**：`pnpm typecheck`（20/20）、`pnpm lint`（0 警告）、`pnpm build`（11/11）、`pnpm desktop:build`、`track-d-workbench-regressions.test.tsx`（8/8）、侧边浏览器实测 `http://localhost:5173/`（0 控制台/网络报错）、`pnpm desktop:dist --dir`（`1.4.2`）、旧包备份（`output/.app-backups/closed-loop-sync-20261126-193456`）、`codesign --verify --deep --strict`、`pnpm desktop:smoke`（`rendererMounted: true`, `recruitmentReady: true`）及 `../BetterMe.app` 双端同步全部通过；记录 `apps/desktop/src/main/hud-window.ts:2` 既有未使用 `path` 导入 lint（超出根 `pnpm lint` 范围，未改动）。

## 地图缩放性能优化与真实四级办公地址反查 · 2026-11-26

- [x] 完成岗位采集 → 存储投影 → 办公地址反查 → 地图渲染全链路梳理。
- [x] 地图缩放与 3D 渲染深度优化：新增 `building-3d-worker.ts` 将 3D 建筑网格编译迁至后台 Web Worker 并以 Transferable 零拷贝回传；在 `building-3d-scene.ts` 中加入交互期 `setInteracting()` 跳过双 Pass 阴影 FBO 渲染和 `gl.getParameter(FRAMEBUFFER_BINDING)` GPU 同步并切换 Shader `u_motion_lod` 轻量着色，预分配矩阵/相机 TypedArray 消除每帧 GC，延迟首帧运动中编译；在 `MapLibrePrototype.tsx` 将城市参考点由 HTML DOM Marker 改为 GPU 原生 GeoJSON 图层，DPR 上限改为 2，校准滚轮缩放步进与 cubic ease-out，合并 `move/zoom` 投影并量化 `--zoom-progress`；在 `AtlasWorkspace.tsx` 稳定传给地图的 props/回调，移除 `map3d.css` 上层 `backdrop-filter`。
- [x] 构建真实四级办公地址反查模块：`apps/web/server/office-reverse-lookup.ts` 实现 Tier 1A（JD 原文/已知字段提取）、Tier 1B（BOSS/51JOB/猎聘/智联公开详情页 JSON-LD 与 DOM 提取）、Tier 2（高德 Geocode + `/v3/place/text` POI 含 GCJ-02→WGS-84 与自动降级 Nominatim/Photon，严格拒绝城市/区县质心）、Tier 3（公开网页摘录+真实地理编码，无坐标仅返回线索）、Tier 4（同城同公司已确认办公点复用）及 24h 本地磁盘缓存；挂载 `/api/network/reverse-office-lookup`、`/api/network/reverse-office-lookup-batch` 与 `/api/network/amap-key`（Vite 开发与桌面运行时共用）；移除 `company-intelligence.ts` 的虚假商圈偏移回退；增强 `apps/job-service/src/office-address-provider.ts` 支持高德 `/v3/place/text` POI 自动回退。
- [x] 前端接通单岗反查（`AtlasReverseOfficePanel.tsx` / `AtlasJobDetail.tsx` / `AtlasJobDetailPane.tsx`）与批量反查（`AtlasAddressEnrichment.tsx`），提供在线高德 Key 本地私有配置及双阶段可审计确认（`unknown` 地点先 `confirmLocation("office")` 再 `previewOfficeConfirmation` + `confirmOfficeAddress` 入图并飞向目标建筑）。
- [x] 验证通过：18 个相关测试文件 245/245 通过（含新增反查单测、3D 交互 LOD 单测、高德 POI 回退单测），桌面回归 34/34 通过，全仓 `pnpm typecheck` 20/20 通过，13 个新增/改动文件 ESLint 0 告警（仓库既有未提交 `packages/opportunities/src/query-index.ts:124` 有 1 处 `prefer-const` 未改动），`pnpm build` 11/11、`pnpm desktop:dist -- --dir`、`pnpm desktop:smoke`（`rendererMounted: true`、`recruitmentReady: true`）、严格签名及相邻 `../BetterMe.app` 原子同步全部通过。旧包备份于 `output/.app-backups/map-reverse-lookup-20261126-192313`。

## 对话寻岗与临时比较 · 2026-11-26

- [x] 独立意向支持版本和回看。试搜、原文比较、收藏回执及持续寻岗走现有工具。原文筛选与订阅复用规则，自定义临时比较支持本机或当前配置的模型生成纯函数。
- [x] 84 项相关用例、95 项 Atlas 工作台用例、全仓类型检查及 lint 通过。真实 Chromium 与隔离 SQLite 对合成招聘原文完成试搜、修订、收藏、启动与暂停；本机 Gemma 在三个样本上生成比较函数并返回可逐字核对的证据。
- [x] Web 资源与 Electron 运行时已同步到仓库 release 目录的 macOS arm64 1.4.2。签名、隔离启动、成品内认证试算与比较均通过，旧版封存于 `output/.app-backups/dialog-job-search.t8pvajb0/BetterMe.app`。

## 四处修复的复审 · 2026-11-26

- [x] 对抗审查的 6 条反例已对照源码走通，并用规则函数复现远程分句误判和查询参数顺序。
- [x] 行为契约审查新增并已复现：冒号后的「不支持 / 否」、英文缩写产品词「远程办公SaaS产品研发」进入优先组；多行摘录的单行引用在清除后仍随用户消息进入模型。收藏主路径未发现新问题。拼音占位无数据佐证。
- [x] 数据一致性审查已核对：整单撤销后再清摘录会把任务置回 ready；「目前不支持远程」「团队不接受远程」留在待核实；核心优势改名撞上未译项时会套用旧英文。三路审查收口，代码未改。
- [x] 修复撤销终态和历史引用。短摘录、多行摘录的单行引用及 CRLF/LF 统一到模型上下文片段遮盖，保留未命中的本人说明，旧对话证据随投影哈希失效。旧版已经清空摘录的任务未补写历史。
- [x] 远程规则确认字段否定、带主语的拒绝、SaaS 产品、逗号后裸词及明确政策，QuickJS 和后台寻岗结果一致。
- [x] 翻译保留已填写的中英混写及拼音，识别旧纯中文占位与明确数字首位残片。生成采用绑定编辑代次，核心优势译文绑定原文。
- [x] 收藏链接参数换序仍可复用回执；缺岗位编号时按唯一官网正文核对；离批次回执可通过本机原始快照核对；未知 ATS 同链接的不同官网编号分开入库。
- [x] Node 24 合并验收 Host/岗位/共享包 106 项、Web 58 项、桌面 31 项，类型 20/20、Lint、双端构建 11/11。装包保留并逐字节验证原生依赖，708 个 Web 文件与 4 个桌面入口匹配构建。仓库成品通过严格签名与隔离启动，旧包 `output/.app-backups/review-followup.iannjzfk/BetterMe.app`。

## 项目问题与多模型交叉审查 · 2026-11-26

- [x] 以 `68aff38` 为基线，同时查看已追踪差异和新文件。三位 Codex 审查代理分别审查行为、工程规则和简历流，并互换反例复核。Node 24 下 Host 119 项、Web 与桌面 144 项现有专项通过。
- [x] 「必须远程」区分岗位工作方式和产品描述。真实 QuickJS 试算与后台确认、拒绝和优先结果同步回归。
- [x] 中文学历和城市编辑不会新建中文英文占位。旧占位进入待生成列表，本人采用前复验当前字段与有效英文。
- [x] 重复官网搜索通过服务地址、规范原文链接和发布编号恢复同岗收藏回执。旧记录可由其保存批次恢复映射，已换发布编号的岗位仍可单独收藏。
- [x] 撤销并清除摘录在置空前记录需要排除的历史消息，后续模拟模型上下文验证保留无关本人说明。旧版已完成清除的任务未回写。
- [x] Node 24 下相关回归 83/83、桌面 31/31、全仓类型 20/20、Lint、双端构建 11/11。仓库内 macOS arm64 BetterMe.app 已同步，708 个 Web 文件与 4 个桌面入口和构建逐字节一致，ASAR、签名与最终路径隔离启动验证通过。

## 项目亮点与设计分析 · 2026-11-26

- [x] 对照当前 `agent-os` 源码分析简历事实与投影、岗位原句与可追溯能力证据、对话寻岗与地图覆盖、Agent 任务账本和桌面本地服务。工作区内的对话寻岗实现按本地能力描述。
- [x] Node 24 下复跑改写保真、证据关联、岗位查询与比较、换情境复测及任务根账，共 97 项通过。未调用真实模型或访问个人资料。

## 岗位地图设置可见性 · 2026-11-26

- [x] 筛选条件、运行状态、招聘平台与来源在同一弹窗内持续显示，导航支持定向进入和键盘回焦。窄屏主设置按钮可达，关键词与地区可在弹窗内编辑。
- [x] 119 项相关测试通过，隔离 Electron 验证桌面和窄屏的三条入口。双端构建、macOS arm64 签名和隔离启动通过。已在用户工作区打开新版并只读核对现有索引和四家平台入口。

## 岗位地图筛选与数据设置 · 2026-11-26

- [x] 聚合数据视图、索引工具和地图连接，快捷词按宽度换行并去重。工作区状态采用响应式布局，弹窗正文单独滚动。
- [x] Atlas 工作区 95 项通过，最终 4 项关键用例复跑通过，Lint 和工作区类型检查通过。隔离 Electron 6 组通过，验证桌面、窄屏、明暗主题和无简历状态。
- [x] 双端构建、macOS arm64 独立包签名与启动验证通过，704 个网页资源和 4 个桌面入口逐字节吻合。当前智联停点由原进程保留。

## 招聘账号面板与本机会话 · 2026-11-26

- [x] 新面板区分已确认、已保留待确认和原站门禁。内嵌区、原站操作和底部动作分区，隔离 Electron 核对 1512×949 和 680×510。
- [x] 复用按 BetterMe 账号和平台隔离的持久分区。原生 Electron 离线两进程复验合成登录的 Cookie、DOMStorage 和确认标记，另一账号隔离通过。
- [x] 修复 BOSS 搜索路径、页面诊断和单页登录后原查询恢复。Atlas 193 项、桌面 31 项、账号面板 7 项通过，类型 20/20、Lint、双端构建和 macOS arm64 隔离启动通过。新包保存在 `output/recruitment-desktop.6AEB5d/mac-arm64/BetterMe.app`。
- [ ] 当前真实智联 `C#` 搜索仍停在应用内登录。智联卡片、完整 JD、批量恢复和猎聘、51job 依次待实测。智联原站缺样式的资源归因仍待确认。

## Atlas 无窗口采集与界面回归 · 2026-11-26

- [x] 更新三处 Atlas 界面断言，并验证普通采集后台模式、登录或验证暂停和桌面内嵌回归。266 个相关测试通过。
- [x] 本机 5173 已接受后台模式，真实 Chrome 的回环合成页确认无窗口进程。全仓类型检查 20/20，macOS arm64 客户端已重新构建和隔离启动。

## agent-os 本机同步 · 2026-11-26

- [x] 从 b28a683 快进 29 个提交到 d5bdde9，保留本地修改及 70 个内容未变的非重叠未跟踪文件。17 个同名原件已备份。
- [x] 全仓类型检查 20/20，定向 Host/UI 测试 44/44，Atlas 受合并影响的 9 项复跑通过。另有 3 项上游旧界面断言失配。

- [x] 工作地图精度阶梯、城市参考圈、视图控件折叠与补全进度；城市参考不参与办公坐标统计。

- [x] 招聘浏览器启动对照：无 DISPLAY 时有窗口 Chrome 报 Missing X server，同机无窗口模式启动成功；未改来源限制与导入逻辑。公开检索“前端工程师”一页：猎聘 18、51JOB 20 张卡片；BOSS未识别到列表且未确认空结果。测试未执行入库。

- [x] 网页招聘账号支持四个平台的本机官网入口和手动正文草稿，不代理登录、不继承 Cookie。

- [x] 私有预览招聘搜索：精确路由 POST + 来源及票据校验，保留本机校验；回归覆盖成功、缺票、错票、错来源和错误方法。能力探测通过，未发起真实平台搜索。

- [x] 采集入口：未连接、无来源转官网发现（保留关键词）、已配置来源同步三个场景测试通过。预览官网发现接口实际返回 36 个已核对候选（Software Engineer，partial）；未将测试数据导入用户索引。

- [x] v0 岗位地图：主页面与 Worker 共用当前执行环境的 origin，不改变预览白名单。浏览器本地预览 Worker 读索引从非 JSON 响应恢复为有效 browse 快照；未写入岗位。

- [x] v0 私有预览：同源握手、岗位浏览、来源列表和采集能力已通过工作区实测；错误来源、缺少票据、非岗位路径均拒绝。实测官网发现 Software Engineer 返回 36 个候选（partial），未导入测试岗位或使用招聘平台个人账号。

## GitHub CI 与 Agent OS 预览

- [x] 修复 Windows 测试夹具和 Intel Mac 打包下载重试，增加正式站与分支预览合并部署。
- [x] 精确提交 ceb84cf 的双路径静态站、本机浏览器、存储隔离和桌面构建验收通过。
- [x] 两个分支在 ceb84cf 的完整 CI 通过。
- [x] 78d6a40 的正式站与预览成品在 45650689660 合并校验通过。
- [x] GitHub Pages 恢复后重试成功。两个公开页面均挂载工作台，分支身份、提交与 32 个资源已核对。
- [x] main 78d6a40 的 Windows 2/5 原提交重跑通过，最新两分支 CI 都通过。
- [x] GitHub Pages 自动发布 45656710622 通过，正式站与预览地址的 build-info 分别指向通过 CI 的 main 与 agent-os 提交。

## v1.4 多平台发布 · 2026-11-25

- [x] 隔离整理岗位采集、Atlas 联动和桌面招聘账号功能，并保留其他未提交修改。准备中英文 README、v1.4.0 版本说明及 Docker 两个归档的发布校验。
- [x] 最新标签源码构建、类型、Lint、桌面 30 项与本机 macOS arm64 成品验证通过。本机静态 Docker 650 次 HTTP 检查和完整 Compose 持久化/恢复通过。现用相邻应用保持原运行状态。
- [x] v1.4.0 同标签空载本机全量复跑通过 5682、跳过 20。GitHub Windows 同标签触及 30 分钟上限，v1.4.1 分组发现独立构建前置依赖缺失。
- [x] v1.4.2 五组执行清单无遗漏无重复，验证清空输出后七个库重新构建及此前 Windows 波动夹具。
- [x] v1.4.2 精确提交本机全量 5683 通过、20 跳过。GitHub 45639340211 第二轮通过 Windows 全部五组及主质量检查，四平台成品和 Docker 验收均成功。
- [x] 公开 Release 已上线并成为 Latest，8 个发行包与 5 份清单核验一致。main、agent-os 和标签同为 be86fa3，默认中英文 README 已核对。仓库内 Apple Silicon 应用刷新且通过签名、资源、隔离启动和退出检查。
- [ ] 四家招聘平台正式账号的扫码、搜索、卡片核对和完整 JD 读取待人工验收。

## 桌面招聘账号与内嵌采集 · 2026-11-25

- [x] 在 Atlas 接入统一账号面板，按平台展示原站授权，确认后可连接下一家，同一工作区可一键采集可用的平台。
- [x] 内嵌及标准浏览器共用既有路由和卡片、完整 JD、岗位身份校验，后台门禁支持原页与原条件继续。仅当前 BetterMe 窗口可访问桌面招聘端点。
- [x] 使用隔离 Electron 和合成 HTTPS 页面验证应用内单视图与持久会话。使用真实回环 HTTP 验证门禁保留、其余平台可采、同搜索恢复和匹配 JD 的正文读取。
- [x] 全仓 typecheck 20/20、Lint、build 与 desktop:build 各 11/11；桌面测试 30 项、Web 采集与界面 221 项、会话路由 31 项、Atlas 工作区 94 项通过。打包前后 macOS 隔离冒烟验证应用窗口可读四家账号，外部请求为 403。仓库成品已同步，旧包备份在 output/.app-backups/embedded-recruitment.ox29fi6n/BetterMe.app。
- [ ] 真实四家账号扫码以及实际平台会话和完整 JD 验收，依平台门禁由本人操作。

## 岗位采集与地图联动审查 · 2026-11-25

- [x] 修复审查的地点和来源归属、统一查询和地图统计、实时采集批次范围、明确下架、Worker 轻量视图恢复、附近企业证据、地图选中点和地址补全。数据层 904 项通过、最终 Web 专项 880 项通过、采集回归 123 项通过、本机真实浏览器隔离端到端通过。
- [x] 全仓类型 20/20，Lint 零警告，双端构建各 11/11，桌面 27/27，macOS arm64 成品完成隔离启动和资源、SQLite、签名校验。

- [x] 走通隔离真浏览器 4 张卡片、2 条实际入库、0 个办公点的正常链路。地图专项 47/47。用临时 SQLite、Worker 和 React 地图探针复现剩余联动缺陷。
- [x] 单次 SQLite 快照修复 jobs.search 城市参考版本竞态，实际 HTTP 与双连接在后台补全提交下复验。Nominatim 使用公开地址通过在线结果到已确认办公点的隔离链路，高德凭据返回 needs-auth。
- [x] 智联显式当前页批量能力已接入并通过隔离回归。51job 恢复已观察的官网静态资源加载，猎聘明确安全中心路由归为待人工验证。
- [x] 最终 Atlas 工作区 94 项、浏览器与采集 API 263 项、平台入口 UI 41 项、桌面 27 项通过。全仓 build、desktop:build 各 11/11，typecheck 20/20，lint 与隔离成品冒烟通过，仓库 macOS arm64 可回退更新。
- [ ] 本轮 Windows 原生包验证。实际 Windows 11 的冻结依赖安装因宿主空间降至约 1.1 GiB 停止，VM 已恢复原停止状态。
- [ ] 真实四家招聘平台卡片和完整 JD 的授权验收。智联本人验证待处理，猎聘 IP 受限，BOSS 主文档未加载，51job 尚无可核对卡片。

## 岗位采集审计第二轮 · 2026-11-25

- [x] 岗位采集独立发布树按 8 个提交推送至 origin/agent-os（8b147c9..b28a683）；188 个文件。类型检查 20/20，双端构建各 11/11，桌面回归 27/27，数据层、浏览器和 Atlas 分别通过 895、380 和 847 项。

- [x] 修复旧卡片阻塞批次、并发重放、浏览器标签身份、官网源身份与下架同步、代理与运行时配置、薪资撤销和 V8 存储升级。同步 Web 与仓库内 macOS arm64 成品。
- [x] 完整适配器与岗位服务 744 项通过，164 文件专项 2,038 项通过。临时库校验 V7→V8，macOS 成品校验 704 项 Web 资源、4 项桌面构建文件及隔离启动。整仓首轮 31 项失败的调查和剩余 26 项复现见 `docs/reports/job-collection-audit-hardening-2026-11-25.md`。
- [ ] 智联真实完整正文需要本人在原窗口登录。四个平台授权后搜索、列表卡片及详情的验收和智联批量仍待进行。

## Agent Kernel P0/P1 审计子任务 3 · 2026-11-25

- [x] Coach 和项目理解评测复用生产提示词、Host 账本块与项目上下文编译。Rubric Judge 获得最多 6000 字符的原始与轨迹证据。
- [x] 三条 `kernel_e2e` 正反例均通过真实内核调度，验证磁盘取证、UTF-16 分页、本人陈述、职业转型三任务共享根账，以及关闭后重开 SQLite 复核。API、ChatGPT、本机 CLI 由合成适配器覆盖多轮派送、修复和累计用量。
- [x] 评测目录 7 套件、33 题、16 条冒烟，设置显示由目录驱动。完整 Meta-Eval 33/33、硬门禁 100%、反例 68/68；原六套件单跑 30/30、反例 61/61。
- [x] Node 24 下合约构建、Host/Web 类型、零警告 Lint、指定测试 10/10、相关内核回归 74/74，临时内核目录清理至零。按本片范围跳过 Electron 打包，推理验收使用合成响应。

## Agent Kernel P0/P1 审计子任务 2 · 2026-11-25

- [x] JD 匹配、提案复核、报告创建与只读恢复，以及对练启动和复开共享当前文档的有效本人陈述。`statement:<id>` 提供原文引用，可编辑条目 ID 继续取自简历投影。
- [x] 本机 MCP 摘要与查询使用同一替代关系过滤，查询支持关闭本人陈述和仅查已确认指标。普通决策与分页 JD/面试的实际拒绝回执向下一轮提供纠正提示。
- [x] Host 30/30、Web 60/60（含使用进程内 HTTP 的原集成断言）、桌面专项 6/6，Host/Web 类型、零警告 Lint、双端构建 11/11。仓库内 `release/darwin-arm64/mac-arm64/BetterMe.app` 已刷新，704 个 Web 文件和 4 个桌面构建文件逐字节一致，ASAR、严格签名及 arm64 SQLite 校验通过。原包位于 `output/.app-backups/agent-kernel-subtask2-VJdMbF/BetterMe.app`。
- [ ] 原生 TCP 的 Web 测试 16 通过、15 项监听遭 `EPERM`。新旧桌面包在隔离启动阶段记录前均 `SIGABRT`，相邻安装包超出本次写入范围。以上三项待正常本机环境复核。

## ChatGPT 账号管理与官方授权接入 · 2026-11-24

- [x] 新增注册使用 `dynamic_agent_client`、稳定的主机标识和应用名。返回用户复用已签发的客户端标识，经一次性回环链接向官方授权页传递身份提示。
- [x] 网页和安装版可按连接删除已保存或未完成的注册，清理账号选择和模型。删除可显示远端撤销结果，下一次添加会清掉旧回执。模型目录错误可显示服务端请求编号。本地 Agent Host 已重启，三个允许的开发来源健康检查均返回 HTTP 200。
- [x] 真实 BetterMe 网页已清除本人确认的 4 条旧记录。官方授权入口实测返回登录跳转。54 项授权与任务专项和 2 项伴写入口测试通过，双端构建 11/11。仓库内和相邻的两个 macOS 成品均通过签名、隔离启动、界面挂载和退出校验。
- [ ] 个人 Pro 工作区在新版上的实际推理需重新授权后验证。服务端的具体工作区准入规则仍需 OpenAI 核实。

## 本地开源模型参考定价 · 2026-11-24

- [x] 归一 Ollama 与托管商模型名，补入 23 条内置基线、参数档位估算与公开目录来源。
- [x] OpenRouter 和扩展 models.dev 写入定价 SQLite，覆盖官方价保护、手动覆盖、ETag、冷却及重开持久化。
- [x] 灵动岛模型行、详情、最近调用及今日合计显示本地云端参考，实际本地费用维持 $0.00 且不影响 API 或套餐折合金额。
- [x] Node 24 验证 Core 9/9、Host 定价与用量 22/22、Web 29/29、Host/Web 类型与 Web 零警告 ESLint、双端构建 11/11。仓库内 BetterMe.app 通过资源一致性及签名检查。
- [ ] 本机代理拒绝连接，相邻安装包在可写范围外，新旧成品隔离启动均 SIGABRT。实时公开目录同步及桌面窗口验收待正常环境。

## 动态模型定价 Phase 3 · 2026-11-24

- [x] 用量目录解析与 SWR 定价刷新，面板打开单次触发，手动重试和刷新走同一认证接口。
- [x] 今日摘要、胶囊、模型详情与最近调用使用当前目录，标注同系、官网失败缓存和内置基线。
- [x] Gemini 优先轻量 Markdown，HTTPS 支持 gzip/deflate/br，按解压字节限制并覆盖压缩样本与大目录。
- [x] Node 24 核对 Core 定价 7/7、Host 定价和用量 18/18、Web 回归 28/28、Host/Web 类型检查、Web Lint 和双端构建 11/11。
- [ ] 相邻 BetterMe.app 无写权限，安装版同步和实时代理官网探测待正常本机环境验收。

## 动态模型定价 Phase 1/2 · 2026-11-24

- [x] Core 叠加目录、精确和同系匹配、来源新鲜度及合并失败状态。静态 lookup 保留旧调用语义。
- [x] 私有 SQLite 原子同步、种子、ETag、失败保留缓存、手动价、七天官网保护和跨连接快照失效。52 行样本首次快照 0.574 ms，热读 p95 0.004 ms。
- [x] Host 用量及日费用读取相同目录，三个价格接口复用 bearer、会话与 owner 校验。桌面运行时使用自身 checkpoint 旁定价库与代理设置。
- [x] Node 24 验证 Core 7/7、Host 定价和用量 17/17、Host 类型、桌面/Web 构建 11/11；认证接口通过进程内请求验证。
- [ ] 当前环境的实时探测遇代理连接失败、回环监听 EPERM。安装版位于可写范围外，官网实际更新和安装版启动待正常环境验证。

## Dynamic Island 用量费用 · 2026-11-24

- [x] Core 共享参考价、归一化、缓存计算和金额格式；Host 私有 JSON 兼容旧档案，保存调用缓存与每日估算；双语界面显示估算、套餐折合、本地免费与缺价。
- [x] Core 258/258、Host 用量 6/6、Web 27/27；Host/Web 类型、Web 零 warning Lint、双端构建 11/11，产物均含费用逻辑。
- [ ] 标准 Host 命令遇 tsx IPC EPERM；Node 直跑 948 项，754 通过、10 跳过、184 失败（其中 143 项明确回环监听 EPERM，另有提供商夹具和 Vork 断言等失败）。桌面 26/27，回环验收遇 EPERM；相邻 BetterMe.app 无写权限，待正常权限环境复验并同步。

## 本机开发服务 · 2026-11-24

- [ ] 标准启动遇 EMFILE、Vite 重试遇 EPERM；侧边简历页面连接被拒绝，三个开发端口未监听。待本人正常权限终端启动后复核。

## 简历一键英文版 · 2026-11-24

- [x] 工具栏新增生成入口；当前可见中文双语字段按缺失英文计数，经现有 Agent Host 和原工作区预算生成待审候选；不外发隐含上下文或未显示经历。
- [x] 中英对照、候选编辑/选择、停止和任务核对；批量采用仅写英文，冲突/数字差异拒绝，保留手工英文和原稿，同一次编辑切换预览。
- [x] 专项 4/4、Web 类型/Lint、双端构建 11/11；关联 Host 96/97，1 项并行超时独立复跑通过。
- [x] 重试桌面分发：克隆实际全局 store，隔离 workspace 离线 deploy 后复用本机 Electron；704 Web/4 桌面构建逐字节、ASAR 完整性、签名、包内 SQLite/PDF/QuickJS 校验通过；相邻 App 与 release 中 arm64 App 同步。旧 App/发行目录可回退 output/.app-backups/english-sync-9jJ2h5，旧 dmg/zip 未重制。
- [ ] 真实模型翻译质量与浏览器/桌面交互验收（新旧 App 隔离启动均在阶段记录前 SIGABRT）；非结构化标签及技能的独立本地化可后续完善。

## Agent 来源设置 UI · 2026-11-23

- [x] 项目理解只读授权立即显示等待、确认成功、可理解错误、结果不明核对；成功展示有效授权列表与撤销，失败保留路径，未知不重复授权。全局 GPT 模型选择器使用独立视口浮层，自动适应侧栏边界、窗口及上下空间；真实页面确认 10 模型和套餐入口完整可见。专项 23/23、Lint、双端构建 11/11、BetterMe.app 同步与严格签名通过；未替用户授权实际源码或发模型请求。
- [x] 系统设置显示时隐藏全屏批注连线（保留原批注定位与关闭后的连线）；来源卡分列任务执行内核和准确推理模型，明确 ChatGPT 套餐与 Codex CLI 的区别。真实简历页面核对当前 GPT-5.6-Sol、连线 opacity=0，未发模型请求。变更源码 Lint、双端构建 11/11，项目旁 BetterMe.app 文件一致性及严格签名通过；新增专项测试启动受 tsx IPC listen EPERM 阻塞。
- [x] 工具与授权卡片去除层叠边框，将来源、执行器、账号与 GPT 模型集中展示；高级备援与刷新横向排列，待授权账号移至当前模型下方。项目理解提交区独立呈现资料授权、实际去向、模型切换和提交操作。
- [x] 浏览器双窗并排实看 GPT-5.6-Sol 及 BetterMe Agent + ChatGPT 路由，无真实推理调用。关联 75/78（3 项原基线失败复现）、Lint、双端构建 11/11；安装版文件校验与签名通过，已同步并保留旧应用。
- [ ] 后续在正常桌面环境完成窗口启动验收；三项基线失败另行检查。

## 简历导入 · 2026-11-23

- [x] 中文 PDF 样本离线提取“中文简历测试”；三页混合样本标出第 2、3 页，保留三张页图，缺图时阻止不完整导入。更新并验证官方 Gemini 默认配置迁移。
- [x] Web 相关用例 34 项通过，核心解析 38 项通过，开发 worker 监听测试受 EPERM 限制。双端构建 11/11，已离线打包并同步 BetterMe.app，包内 704 个 Web 文件与 4 个桌面构建文件一致，签名与原生 SQLite 校验通过。
- [ ] 真实视觉模型推理与桌面窗口启动验收。隔离配置下新旧应用均在启动日志前 SIGABRT，单独启动新桌面运行时可重现回环监听 EPERM。

## 本机服务启动 · 2026-11-23

- [x] 复核 127.0.0.1 页面打不开的原因：当前 Vite 仅监听 `[::1]:5173`，侧边改用 `http://localhost:5173/?workspace=agent` 并实际确认登录页可见，后端监听保持。
- [x] 本轮再次实看侧边登录页并保留 localhost:5173；确认当前前端 cwd，直接启动 Agent Host 实际仍因已有 builtin-idp 目录 chmod EPERM 退出 1，未将前端可见记为后端就绪。完整启动继续受当前权限阻塞。
- [x] 原工作区依赖构建缓存就绪；Node 24.19.0 配合轮询模式直接运行 Vite，5173 首页 HTTP 200，侧边浏览器已打开并保留登录页。
- [x] 本人执行终端命令后，Web 5173、Agent Host 5179、岗位服务 5178 均监听；侧边 localhost:5173 登录方式已正常加载，本机账号连接错误消失。此前会话内的 EPERM 阻塞已由本人正常权限启动解决，PID 7447 已不代表当前前端。未代登录，后续由本人使用原账号进入；端口监听不等同于全部业务验收。

## 本轮本地提交 · 2026-11-23

- [x] 按用户要求汇总本轮 44 个源码、测试、基准和报告/记忆文件为一次本地提交；提交主题覆盖持久任务日志、共享预算、运行生命周期及领域执行器。沿用最终 Host 260/260、类型/Lint、双端 11/11 验收，推送未执行。各阶段旧“未提交”记录保留其原时点含义。

## 有界模型输出执行器 · 2026-11-23

- [x] Mac 原工作区接回本地前六片，JD OCR/JD intake/职业指导/Studio analysis 共用预算准入、归档、完成检查、有限修复及交付循环。
- [x] OCR 每轮先复核全部原图、会话后计费，单次 send 传多模态参数；Studio 前/后/最终授权、冻结 schema、敏感输出及各类旧限制/结果格式维持。
- [x] 首轮缺创建入口导入已修复；最终完整 Host 260/260、类型/Lint、双端构建 11/11。主内核 1785→1675 行。报告 `docs/reports/agent-bounded-executors-2026-11-23.md`。未修改测试期望/个人数据、真实模型调用、安装替换或提交推送。
- [ ] 自由对话/经历精炼及 Inventory 执行入口，普通简历/项目理解领域分离，根并发/回执增长基准、真实模型和升级回退。

## 领域执行器与统一准入 · 2026-11-23

- [x] 绑定当前运行的 typed checkpoint / 预算准入 / 一次性模型发送；保留原 checkedAny、根与账号账本和生命周期约束。
- [x] JD/模拟面试合并分页决策循环，各自保留解析、证据精确读取、人工状态及交付协议；委员会领域编排迁出，完整 wire replay、源码核验及迟到私有归档维持。
- [x] 主内核 1941→1785 行；Host 260/260、最终三类定向 31/31（包含于同一范围）、类型/Lint、双端构建 11/11。详见 `docs/reports/agent-domain-executors-2026-11-23.md`。未改测试预期、真实个人数据、安装版或提交推送。
- [x] 有界单输出执行器（OCR/JD intake/Coach/Studio analysis）完成；其余待验见第七片。

## 多轮任务预算感知与收尾 · 2026-11-23

- [x] JD 匹配、模拟面试接共享有效预算与决策/页读取最低成本、根和账号短期保留、最近真实耗时估计；最后一次决策可交付，不能徒劳读页；仅页不足允许一次反馈收尾，明确保留精确停点及用户相位。真实计量不进入模型修复上下文。
- [x] Studio 评委按协议首次页/评估配对、实际来源准备/预后验和终审独立复核保留最低容量，页批次动态准入；低预算不发无后续调用，旧完整 wire 原 key 重播且不新模型；最终来源验证后发布完整报告。
- [x] 6 新场景、两项原低预算断言按新规则更新，最终 Host 260/260、类型/Lint、双端 11/11；报告 `docs/reports/agent-multiround-closing-2026-11-23.md`。未真实个人模型/档案、安装替换或提交推送。
- [x] 提取 JD/面试共享分页执行器、委员会适配，保持领域授权与原内核；其余待验见第六片。

## Agent 运行生命周期集中与故障收尾 · 2026-11-23

- [x] `TaskRunLifecycle` 统一运行注册、启动/当前代次检查、心跳单飞/根计时器、停止/取消/会话撤权、迟到结果核验、独立恢复、资源释放及关闭。11 路执行器移除重复异常收尾，领域各自策略与账本维持。
- [x] 四项红绿竞态/故障：关机期间等待授权不启动、关闭出口失败不泄漏 owner writer、暂停出口失败可明确恢复、已准入未派送关闭不实际调用；组暂停单档案导出失败不遗留其他运行。已提交预算不退款，保持旧未完成结果不自动重放。
- [x] 原 Mac 环境断开后已重连并验收。254/254、Host 类型/Lint、双端构建 11/11；见 `docs/reports/agent-run-lifecycle-2026-11-23.md`。未实迁用户数据、替换安装版、提交推送。
- [x] JD 匹配、模拟面试及 Studio 评委共用收尾预算与耗时预测，最小真实代价与断点行为验收通过。
- [ ] 进一步领域执行器拆分及根并发/增长基准，真实模型和升级回退另验。

## 高频活动增量与存储实测 · 2026-11-23

- [x] 可重复执行 `apps/agent-host/scripts/benchmark-task-journal.ts`，三组 0/24/100 无关历史、约 5/263/787 KB 任务；三次纯心跳目标 JSON 写 16,293/790,437/2,363,301 B 和读 32,582/1,580,870/4,726,598 B 均降为 0。热读/摘要/运行轮询没有稳定延迟改善，不宣称 SQLite 全盘 I/O 或真实模型性能降幅。
- [x] 同 SQLite 权威增量表、检查点/代次/修订匹配、活动通过完整检查点原子合并，冷启动待导出恢复；schema 1 无损升级、schema 2 缺表拒绝。真实子进程强制退出后二次导出故障不退款、不重放；暂停导出准确活动用量。
- [x] Host 249/249，类型/Lint、双端构建 11/11。报告 `docs/reports/agent-task-heartbeat-benchmark-2026-11-23.md`。未实迁用户档案、提交推送、替换安装版。磁盘空间已恢复。
- [x] 运行租约、时钟、停止、取消与恢复生命周期统一模块完成，五项新增竞态/故障回归通过。
- [ ] 扩大根成员并发及历史/回执增长基准，其他循环任务收尾预算、真实个人升级/回退和模型质量待验。

## SQLite 任务权威账本与检查点 · 2026-11-23

- [x] 切换默认 SQLite 任务存储；快照、累计用量、根/父/作用域和摘要同事务提交，根预算基于真实成员；全局摘要直接读投影，不扫描无关历史档案。
- [x] 旧 JSON 字节不变的全量事务导入与磁盘预检；兼容副本缺失及待导出恢复、旧写冲突、已激活数据库缺失拒绝、批次游标恢复、迁移中途回滚及预订导出失败不实际派送且不减少已提交用量。
- [x] Host 246/246（含新增故障注入）、类型/Lint、双端构建 11/11；报告 `docs/reports/agent-task-journal-2026-11-23.md`。未实际迁移个人档案、提交推送或替换安装版。
- [x] 三组不同任务规模与快照体积真实本机 I/O 基准及纯心跳写放大优化完成；详情见本轮第三片。
- [ ] 完整检查点仍写快照与镜像；扩并发及增长负载基准，拆分执行生命周期，实际用户升级和回退验收另行进行。

## 任务索引与根账渐进迁移第一片 · 2026-11-23

- [x] SQLite 持久归属索引、旧档案验证导入、JSON 发布/心跳同步更新；根/作用域和详细列表按索引定位，原任务真实计费/检查点权威维持。
- [x] 合成 24 无关档案热路径元数据检查 480→0，新写不全扫描；旧数据增量补齐和重启、缺失/改归属的已计费子档案拒绝与恢复通过。无工具且缺必要证据时停止固定读空转。
- [x] 最终关联 Host 230/230、类型/Lint、双端 11/11，未实迁用户数据、提交推送或替换安装版；报告 `docs/reports/agent-task-index-2026-11-23.md`。
- [x] 第二片：事务性使用量、检查点及任务日志单权威迁移及故障恢复；默认 SQLite 全局摘要投影已替代兼容扫描。实际规模基准和安装升级回退仍待。

## Agent 资源调度与生命周期 · 2026-11-23

- [x] 普通简历 Agent 根账保护，普通/项目任务共用短期 SQLite 账号收尾租约；实际准入、释放和到期回收不退款，跨根与计量消费者并发测试通过。
- [x] 最近三次有效决策耗时的保守预估、两类任务的收尾前时间判断、配置模型空闲缓存淘汰与租约隔离；40 配置及存活绑定回归、暂停/重开/租约过期回归通过。
- [x] 最终关联 Host 120/120、类型/Lint、双端构建 11/11；未修改前端或替换安装版，未使用真实私人模型/资料。报告 `docs/reports/agent-resource-lifecycle-2026-11-23.md`。
- [ ] 根账/检查点渐进 SQLite 迁移第一片索引已完成；继续原始任务日志/检查点事务存储、性能基准、其他循环任务保护、账号预留呈现、真实质量/时间评测、已安装原生包及前端/部署审查问题。

## 普通简历 Agent 收尾准入与明确续执行 · 2026-11-22

- [x] 在既有预算控制模块增加普通决策收尾计划、来源版本成本与能力行动预算；按根账/账号余额拒绝消耗收尾资源的调查，完整保存拒绝请求与证据，后续由模型自行改选。
- [x] 搜索匹配文件数按下一次来源复核额度限定；生成工具及每次修复须保留完整资格验证和后续决策容量，不增加权限或伪造交付。
- [x] 明确恢复同一已授权任务后复用此前精确固定成功回执；用户新回答、未完成与动态来源保持原边界。重启后 5 模型/2 工具、原稿不变；中英文任务停止提示。
- [x] Host 83/83、Web 面板/客户端 28/28、Host 类型与改动源码 Lint、双端构建 11/11；独立简历候选稿已渲染检查，不采用到 FactBase。验收 `docs/reports/agent-career-closing-2026-11-22.md`。
- [ ] 普通 Agent 跨任务持久收尾预留已于 11-23 补齐；真实模型扩大样本、其余循环任务迁移和 ASAR 安装版正常打包/签名/原生验证及替换仍待（不覆盖现用应用）。

## 官方 Sign in with ChatGPT DevKit 接入与官方风格 UI · 2026-11-22

- [x] 引入官方 `packages/siwc-local`（`@siwc/local`）与 `packages/siwc-react`（`@siwc/react`）工作区包，保留 OpenAI Noncommercial License v1.0、第三方声明、修改标注、品牌 SVG 与 OFL 字体。
- [x] `apps/agent-host/src/chatgpt` 迁移至官方 `@siwc/local` 与 OS 加密存储（`chatgpt-auth.json` v3、`0o600` 权限；Electron `safeStorage` 经主进程私有 IPC、独立 Node 使用 macOS Keychain/Windows DPAPI/Linux libsecret，无明文回退）；删除旧明文 `store.ts`；新增多账号切换与 `response.completed` 真实 token 用量透传。
- [x] 按官方 `composer-plan-usage` UI 规范实现 `ChatGptComposerMenu`（浮层模型列表与三级脑形图标、勾选态、分割线、蓝色 ChatGPT 套餐开关、底部官方 `@siwc/react` `ChatGPTUsageIndicator` 与 `Manage usage ↗`），并升级 `ChatGptAgentControls`、挂载至 `AgentWorkspace`/`AgentCompanion`/`ProjectUnderstandingPanel`/`DesktopSettings`/`AgentTopBarStatus`，修复 Electron `desktopApi.openExternal` 外链打开及亮/暗色与侧栏样式隔离。
- [x] 终验通过：`pnpm typecheck`（20/20）、`pnpm lint`（0 warning）、ChatGPT 后端/UI/桌面加密回归（44/44）、`pnpm test:desktop`（27/27）、`pnpm test:runtime`（13/13）、`pnpm desktop:build`（11/11）及隔离 Chrome 实机亮/暗色与设置页截图验收（0 页面错误、0 资源失败）。
- [ ] 未用真实个人 OpenAI 账号完成线上 OAuth/模型调用，也未替换相邻既有 asar `BetterMe.app` 安装包；待本人用真实账号实测授权回调与额度页联动。

## 第九阶段：真实模型自主纠错 · 2026-11-22

- [x] 旧版真实本机 Gemma 4 直接读取支持题失败（5/2、93.9s、3 拒绝、原稿不变），已锁定模型及原始档案；其他三组尚未运行。
- [x] 精确授权读取请求、最低输入缺口、当前失败原因及纠正提示；不代选、不扩大授权。失败链红绿回归 2/2、Host 类型通过。
- [x] 第一次同模型同题实际复验 9/4、136.3s：正确读字段、4 工具成功、3 复用；未读本人资料而等待回答，评分仍失败。进一步补齐来源状态与重复无进展反馈；关联 153/153、Host 类型/Lint 通过。
- [x] 第二次同题真实复验 6/3、98.6s，全部三次来源读取成功、0 重复；仍因原字段锚点和证据引用不合规未交付。完整已读字段精确草稿锚点、本人 ID 区分、失败纠正接入，最终专项 2/2、Host 类型/Lint 通过。
- [x] 第三次同题实测：3/2，43.1s，0 错误/重复/拒绝，未查阅本人材料即等待回答，未通过；没有真实草稿结果。
- [x] 同版四真实条件 1/4：团队未知通过，支持题三组不通过；6/3 构建和复用条件均自主直选且缺原引用。新增显式 `draft_from_anchor` 解析精确读证据，归一完整候选后原守卫校验；拒绝非简历锚点和不存在支持 ID，通过 SDK wire 模拟，相关 36/36、Host 类型/Lint。
- [x] 新协议同题真实直接组首次通过 5/3、65.5s，先错锚点拒绝一次后自主纠正，独立证据/文字评分通过，候选待审核、原稿不变。
- [x] 新协议四条件真实矩阵 4/4（旧 1/4），3 支持精确草稿+1 未知追问；17 模型/12 工具全观测，0 工具失败、0 重复；构建/授权复用均自主直读，未证实真实造工具，未采用原稿。
- [x] 最终关联 154/154、Host 类型/Lint、差异格式检查通过。
- [ ] 磁盘约 2GiB，进一步释放后双端构建；扩大独立任务和重复采样、真实有能力缺口任务及语言本地化。完整原始档案及结果见 `docs/reports/agent-decision-recovery-2026-11-22.md`。

## 普通简历 Agent 自主决策效率与完整计量 · 2026-11-22

- [x] 当前预算、最低挂载输入、每轮成功/失败及重复读取提示；不强制下一步或补齐阶段。仅同轮固定资料精确原回执复用，动态源与生成执行仍核验，不新增证据或工具收费。
- [x] 普通模型决定/源码生成返回按编号保留摘要、实际 Provider 回执及决定采纳状态；迟到仅私有归档且不改变公共修订号。独立资格、实际输入验证、目录源版本复核逐次计量，未完成保持未观测。
- [x] 合成重复读取 4 模型/2 工具，原逐次 3 工具；四组组合任务独立评分均过，构建/复用缺测 5/1 降到 0/0。SDK 模拟归档 5/5 Provider；最终关联 152/152、Host 类型/Lint、双端构建 9/9。验收 `docs/reports/agent-decision-quality-2026-11-22.md`。
- [ ] Ollama 11434 仍未连接，真实自主选择/质量/耗时/token 待验；未启服务/下载/切云/发私料/替换安装版。

## 能力组合与独立任务质量评估 · 2026-11-22

- [x] 普通简历 Agent 可选 `review_evidence`，只复核已挂载且实际观测的特定 JD 条目、字段及证据；实核源片段、来源回执和当前转换版本，独立计一次工具。本人陈述仍未独立核实，团队背景非个人事实；不创建证据/自动改稿/采用，不强制组合。
- [x] 合成直接读取、首次构建组合、重启明确授权复用、团队未知四种路径独立证据验收；根账 5/4、8/11、6/6、6/4 模型/工具，最后一种显式记录一次被拒稿。成功核验的组合均 1/1；缺源/伪造/失效测试拒绝。最终关联 150/150、Host/契约类型/Lint、双端构建 9/9。
- [x] `pnpm evals:capability-composition` 真实本机入口覆盖直接、可构建、合格夹具授权复用和缺本人来源案例，锁定案例/实际模型/源码/预算、实际 Provider 计量覆盖；模拟本机 SDK + 独立 setup 验收通过。完整验收 `docs/reports/agent-capability-composition-2026-11-22.md`。
- [ ] Ollama 11434 未连接：真实模型选择/任务质量/耗时/token 仍待验；内部资格和执行的根账已收费但尚未分别落独立普通工具结果行，不把缺测当成功。未启动服务、未发私人资料、未替换安装版；原生 CLI 持续会话独立待验。

## 能力发现、补齐决策及精确版本复用 · 2026-11-22

- [x] 普通简历 Agent 每次决定及 `discover_tools` 读取仅任务本地和明确授予版本；实核摘要、资格及撤销。`material-lines-v1` 缺口、缺输入、缺授权、不可用、资源不足分列，预算按根账与账号剩余估计，当前待派送/预订扣除；未支持配方不可构建。
- [x] 同配方有当前合格版本时拦截重复生成/资格检查，原请求照常入账；无选定材料不构建；已知不可用版本不自动补齐。精确授权在查库前、实际运行与原子采纳前复核；实际结果不替代本人确认。
- [x] 合成首任务重复请求仅 1 生成和 1 构建，独立批准后重启新任务明确授予并复用 0 新生成/构建，输入重新验证；无授权和撤销拒绝。最终关联 135/135、Host 类型/Lint、双端构建 9/9。验收见 `docs/reports/agent-capability-discovery-2026-11-22.md`。
- [ ] 真实模型自主选择与质量/成本对照、更多职业资料配方独立验收待完成；原本岗位导出/证据服务授权及库保持隔离，不宣称通用自主造工具或原生持续会话已落地。

## 连续调查上下文效率与真实 A/B 验收底座 · 2026-11-22

- [x] 完全一致的当前活跃目录清单只在提示提供一次；回执用 grant/path/version 精确引用，不改变原始清单、错误、证据、预算、用户消息或权限。编译器记录同保留回执实际规划字节与展开差值，较紧上限仍保留完整可选回执。
- [x] 修复 SDK/本机兼容传输/Codex 缓存输入实报归一与账户 meter 转发；缺测、冲突及非合法子集保持未知，报告覆盖与已覆盖输入比例。三组配对脚本通过全部证据评分，规划字节 198,856→175,500；最终关联 122/122、Host 类型/Lint、双端构建 9/9。
- [x] 本机真实项目评测新增普通调查模式、expanded/compact 两组及独立运行比较器，锁定案例、模型摘要/版本、协议、预算、问题与源码并检查完整回执。操作和验收：`docs/reports/agent-context-efficiency-2026-11-22.md`。
- [ ] 本机 Ollama 11434 未连通，真实模型输入输出 token、Host 等待和语义质量 A/B 待验；扩展矩阵 HTTP fixture 遭 listen EPERM。未启动服务/下载模型/调用云端/替换安装版，真实 native 持续会话独立待验。

## 外部 Agent 派送生命周期与回执 · 2026-11-22

- [x] task/lease/authorization 绑定单飞，账号预算前拦截重复同时派送；只释放派送归属 holder 能取消运行，撤权或关闭及时发出取消信号。未退出的底座不能利用重建绑定再次派送；被取消排队者及时返回，串行物理进程屏障和临时目录清理保留。
- [x] 四个现有 JSONL 解码器校验可选会话标识同次一致，Codex 必须为一轮完整开始与结束，OpenCode 不接受重复起步，原有工具事件拒绝不变。每次完成的 native 物理派送独立 Host ID、模式和会话标识是否出现的回执进入 provider journal；缺实报 token 不估计或丢掉回执。
- [x] 合成进程连接真实 NativeAccountTools、实际 SQLite 准入与任务 runtime：90/90 关联回归，源文件 Lint、双端构建 9/9 通过；取消、忽略取消后的迟到输出、队列、不相干租约、两次独立目录、预算与隔离均有断言。
- [ ] 实际 CLI 多轮物理进程、真实模型时延/用量及质量实测尚未完成；工具权限不变、无隐式 resume 或重试，未执行真实模型/替换安装版。本阶段不宣称 native 长会话已上线。

## 外部 Agent 任务边界与上下文编译 · 2026-11-22

- [x] 外部 native 适配绑定池按任务 ID/租约/运行时授权指纹复用；活动条目不可逐出，闲置可回收，释放、失权、登出和关闭使老绑定不能再发送。CLI 进程和原生工具隔离不变。
- [x] 项目读取决策动态 Schema 锁定当前任务活跃 grant；分页仅在有效证据清单存在时可用。Host 先审模型决策再分派、工具仍复核授权；外部 Agent 不直接持有 shell、写文件或任意 MCP 权限。
- [x] Host 编译项目上下文：原样活跃用户消息/证据/索引/共识保留，完整模型输出仅在私有审计，最近整条工具回执按预算投影并报告已省略计数；预估 token 基于 UTF-8 及该任务实报输入密度，非精确供应商 tokenizer，另存 prompt hash、字节和估计。必需上下文超额于模型预订前停止，同轮可续跑；源核验维持。
- [x] 注册表 Codex 运输修正为 JSONL，仅四个已接入适配器声明实际文本、结构化输出与沙箱能力，未接入三种运行时仅供发现；不声称原生 resume/tools/multi-agent。
- [x] 108/108 关联；Host 类型、源码 Lint、最终双端构建 9/9。期间并行 Vork 修改短暂阻断类型检查，后续最终正常，未覆盖其修改。离线 tokenizer 依赖请求因 pnpm 现有 store 路径不一致未安装，无依赖变更。真实模型未调用，旧进程与安装版未替换。
- [ ] 真模型输入量/质量对照、受控长进程协议及其取消/撤权/资料范围验收；当前 native 仍 ephemeral，不能把无状态绑定池当物理长会话或支持原生 MCP。账户预算 UI 与其余专用上下文编译继续待办。

## 统一账户派送准入与跨命名空间预算 · 2026-11-22

- [x] 同一 owner 的模型调用经公共 dispatch 入口，职业 Kernel、训练、代码、能力生成、PDF2zh、Studio 本地补全/嵌入/获批云端披露共享；保留固定本地权重、身份租约和显式授权，不偷偷替换底座。
- [x] AccountModelBudget SQLite 先行准入，按本地日期分别记录模型和 Kernel 工具次数；三个命名空间注入同一实例。显式额度修订、每日计数、并发/重启不超支、账本异常拒绝，不从旧 telemetry 推测历史；GET usage 与 PUT usage/budget 已实接认证路由，默认两个账户上限为 null。
- [x] 项目收尾计划考虑根账与账户余额较紧者，账户已耗尽时不占根模型槽，不生成虚假未知回执；竞态已保留的根预订不退款。合成 3 次账户工具在首任务探索/源复核/确认用完，另一命名空间仍可仅总结。预算拒绝在能力生成、训练、代码、PDF 与隐私入口明确停止，保留原业务约束。
- [x] 137/137 关联回归，Host 类型/Lint、Web/桌面构建 9/9；HTTP owner 隔离新增断言在监听 EPERM 下未实际运行。未调用真实模型或更换现有运行进程/安装版。
- [ ] 账户预算 UI 与真实使用验收；账户级收尾槽的跨任务预留、非 Kernel 的非模型专用操作预算及真正 Token 上下文管理；外部 Agent 长会话、任务级 MCP、独立能力验证与复用。

## 目标驱动 Agent 内核首版 · 2026-11-22

- [x] 明确 Agent 自主决策和 Host 权限/预算/验证/确定性业务命令的边界，保留个人 Agent 与能力闭环定位。
- [x] 13 个任务类型的创建与运行派发集中到静态 TaskDefinition 注册表；不编码固定推理阶段，不改变既有任务契约、根账、业务状态和显式成长步骤。
- [x] 项目理解把目标、最新请求、已提交观察、上次调查重点、收尾约束汇入下一次决策；模型可改变重点，完整同轮重复 list/read 复用原回执不派送新工具，失败、截断、搜索及显式证据页不复用，新轮重新调查不被历史观察误判为停滞。保留全部来源鲜度核验和确认费用。
- [x] 最终专项项目+盘点 28/28；广泛相关测试 161 通过、5 因 127.0.0.1 监听 EPERM 被阻。契约与 Host 类型、变更源码 Lint、最终 Web/桌面构建 9/9 通过；未替换旧安装版或重启现有进程。
- [ ] 真实模型调查重点和质量/耗时对照；跨任务命名空间账本、绕行模型入口、Token 上下文管理、外部 Agent 长会话及任务级授权通道仍未完成。

## Agent 预算感知、阶段收尾与续执行 · 2026-11-22（项目理解 P0/P1 已落地）

- [x] 核对实际中断：模型 5/12、工具 30/30、活动约 69 秒、证据 40 段，9 个文件版本；探索 21 次、版本复核 9 次，摘要尚未生成。
- [x] 定位问题：下一轮收尾前的全活动来源复核会先耗额度；read 批次最多 8 项但未整体预检未来收尾成本；现有 resume 路径开启新 projectTurn。
- [x] 基于共享根账实现动态收尾预留、逐项批次准入、搜索文件数约束、未产生新观察的批次主动收尾、阶段成果与明确追加额度，禁止隐式扩大根上限。合成 8 次工具上限下 4 次到待确认、6 次完成确认；7 次搜索额度保留三文件复核并正确确认。
- [x] 持久工具请求/游标和未提交模型结果标记，接受原轮次恢复授权；重启读取不重复执行已提交结果、未提交的只读重试真实计费、重复恢复幂等、未知模型调用不自动重放、并发保留收尾模型槽。来源/撤权验证规则保留。
- [x] Web/桌面共享源码预算面板、收尾/阶段结果、明确恢复与新增补充入口；合计 110/110 关联回归、Lint、最终双端构建 9/9。额外 HTTP 1 项及桌面 1/24 因监听 EPERM 未运行通过；桌面其余 23 通过。
- [ ] 真实旧中断任务需本人批准调额和点击恢复；现有安装版 asar 尚未同步（既有发行依赖访问限制、磁盘空间紧张），不能以源码构建代替安装验收。目标覆盖计划、全任务适配与已落盘但未经决策验证的模型输出安全重放仍待下一迭代。


## Agent 真实过程与输入生命周期 · 2026-11-21

- [x] 项目任务从内核主日志投影到既有会话面板，读取授权文件名、真实证据行号、上下文准备计数、模型返回及 provider token 回执；活动状态、最近回执和可展开历史使用动画且尊重减弱动效设置。无回执不模拟命令，不展示私有推理。
- [x] 伴写任务轮询显示真实内核阶段；Agent 整理与原始补充区分，历史默认收折；只对实际采用的修改展示差异，不把原始口语原样作为捷径候选。
- [x] 项目理解在服务端受理并增加轮次后清空已提交输入；伴写保存已提交原文用于核对证据，输入框仅呈现未提交草稿。未成功受理或未知结果不丢草稿。项目移交不重复原文、不含未提交输入，不自动确认个人贡献。
- [x] 相关内核与 UI 联合回归 134/134，末次前端 75/75；原进程 5179 仍未更新，未开展真实模型效果验证。
- [x] 最终项目内核专项 16/16（含真实合成文件路径与行号、实际上下文计数回执），改动源码 Lint、`pnpm desktop:build` 9/9 通过。
- [ ] 等待重启并实测真实 Agent 用量，旧六次无法重建；真实可视布局和整段专业改写质量需在本人授权的新轮次核对。桌面发行打包受依赖访问限制，现有安装版未替换。

## Codex Token 计量与项目理解面板 · 2026-11-21

- [x] 修复 Codex `turn.completed.usage` 被原生适配器忽略的问题，保留合法的输入输出计数，传到职业任务的账号级用量计；无效/缺失数据不作估算，缓存输入不重复计数。
- [x] 顶栏和详情在调用存在但全部未计量时显示未知；用量空闲轮询缩短到 5 秒。
- [x] 项目理解面板统一标题与阶段条、可展开资料设置、对话气泡和固定的三行输入区，保留授权、确认与草稿交互。
- [x] 原生实际适配器接合成完成事件到用量计的专项、职业任务运行时及前端回归首次 83/83；末次前端 35/35。
- [ ] 本机真实浏览器连线超时，待本人新对话后核对顶栏 token 与实际侧栏视觉，旧六次未计量无法回填。

## 简历驱动的持续后台寻岗 · 2026-11-21

- [x] 新增本机岗位服务专用 SQLite 持久任务与候选收件箱。首次探索、自动扩展批次及定期刷新互相衔接，携带未探索链接、近期查询与任务进度，明确暂停可取消在途结果写入，服务重启恢复任务。
- [x] 简历顶部和官网查询面板均可直接开启；保留当前账号的任务凭据与全部简历版本的通知入口。全局铃铛、未读、已读、优先与其他线索入口、原文链接及逐公司显式启用来源；可选浏览器系统通知，桌面通知桥仅通用提醒文案。
- [x] 筛查官方开放状态、核心技术要求/标题、职位方向与集团/企业披露的依据，加分技能不当作必备；明确需较多/提及出差进入其他线索，未知出差列待确认；补充技能用于同层匹配排序。重复职位跨轮去重、已读不会反复报警；明确关闭则从待审阅移出。
- [x] 独立实测上传合成 C#/.NET 简历，在关闭面板后全国搜索从 7 家 11 个相关在招职位扩大至 9 家 13 条，1 条低频出差优先、4 条出差待确认、8 条其他线索；未读 5，重读后可暂停并刷新页面恢复。实际岗位来源和岗位索引始终为零（尚未选择公司）。示例明确低频出差为安捷伦上海实验室自动化软件；博世、医科达、马士基、微软有核心技能符合但出差未知的职位。
- [x] 专项 10/10（持久恢复、权限、精确匹配、取消、去重、关闭重现、多渠道探索），全仓 Lint 与双端构建（9/9）通过；开发岗位服务新入口已实际响应。
- [x] 冻结桌面成品在独立的合成身份中上传 TXT、确认开启、关闭面板并从岗位应用的全局铃铛看到新提醒；打开安捷伦官方职位，显式确认后仅登记一条公司来源，标已读、暂停成功。桌面通知桥可用；本机相邻 BetterMe.app 已原子更新并通过签名完整性检查。

## 简历驱动的多轮招聘官网探索 · 2026-11-21

- [x] 按简历发起搜索后创建延续任务，服务端保存访问和查询进度、发现的链接、企业及岗位。自动多轮核对，支持暂停后继续扩大，切换条件或关闭简历任务取消在途读取。
- [x] 从通用网页搜索及公开按地区/岗位组织的索引获取链接，跟进新招聘租户和普通企业招聘页；核对实际开放职位、原文技能与出差，支持已发现目录和 JSON-LD 页面生成采集来源。企业集团资料由公开实体与实际招聘租户关联查证，保留出处。
- [x] 真实独立浏览器从上海示例简历调整到全国并勾选外企与少出差，初始 8 家公司，三轮后 10 家、17 个官网在招岗位，待核对线索与剩余链接可继续查看。新发现为科磊上海和丹纳赫集团徕卡显微系统苏州，均从公开索引回到未预设的企业租户，读取招聘系统开放状态。独立测试库在确认前 0 来源、0 岗位，确认徕卡所在招聘板后只增 1 个来源，预览读回 5 个原文岗位。截图在 output/playwright/resume-agent-discovery-20261121/。
- [x] 来源、岗位服务及前端相关回归 720 通过、3 条件跳过；末次冻结的专项 32/32、Lint 与双端构建通过。新增回归覆盖未知招聘租户、普通官方网页的可复用采集目录、任务暂停/续查、跨身份和不同条件拒绝复用。BetterMe.app 已更新并在原生临时身份从上传到自动完成 3 轮，上海显示 5 家公司，过程中无公司启用或岗位入库请求。

## 扩大简历页的跨公司搜索范围 · 2026-11-21

- [x] 新增 SmartRecruiters 跨公司实时公开索引、Workday 企业招聘站与微软招聘站，扩大已有 Workable 与网页覆盖。按不同雇主轮流核对和展示，明确区分简历技能与招聘原文相关技术。境外总部资料链接独立于在华主体股权。
- [x] 浏览器桌面实测从上海 4 家、9 个岗位扩大到全国，合并显示 7 家、15 个已核对职位；查看采集确认前，测试库中公司来源及岗位数均为零。独立服务直接按全国与 C# 为主技能实测 8 家、13 个已核对职位，含 6 家有海外集团资料。
- [x] 手机独立实测合计 8 家、16 个官网岗位、1 条待核实线索，其中 6 家有集团官网资料；仅确认安捷伦后来源数从 0 变为 1，采集预览读取 5 个官网岗位。归档截图在 output/playwright/resume-broader-review-20261121/。
- [x] 公开来源和岗位服务专项 699 通过、3 项条件跳过；简历页面板和上传回归 15/15。补充全国与城市的区分、有企业集团资料的来源验证、出差字段和值分行及先收录单岗再刷新公司来源的去重验证。
- [x] 双端构建 9/9、全仓类型检查 16/16 及 lint 通过。本机安装版已更新，原生窗口从临时身份上传 TXT 后查上海并扩大到全国；这次全国请求有 8 家公司、13 个来源标记开放的岗位，浏览期间没有登记来源或收录岗位。

## 简历页一键查询官网岗位 · 2026-11-21

- [x] 编辑与预览共用顶部「按简历找岗位」。导入本身不触发外部招聘查询，点击后在同页显示按公司分组的结果、匹配技能、在招状态与官网链接；支持调整条件、单岗收录和启用公司来源。
- [x] 以虚构 TXT 简历、独立浏览器身份与空索引验收。1424 和 390 像素首屏均显示 1 家公司、3 个已核对职位及 4 条待核实线索。选择收录并刷新公司来源后索引含 8 个不同职位。回归覆盖隐藏经历、技能条目辨认、个人信息过滤与城市级公开搜索条件。
- [x] 网页与桌面构建 9/9、类型检查 16/16、Lint 和相关回归通过。相邻 BetterMe.app 已更新，在原生窗口从虚构 TXT 上传走到查询，仅发起一次岗位搜索，留在简历页并获得 3 个已核对官网岗位，搜索未触发收录或启用来源。

## 简历工作室首次打开与窄窗布局 · 2026-11-21

- [x] 将工作区基础布局放到首屏样式。已在原标注窗口观察到纸张恢复，右侧批注重新指向左侧原文，底部状态栏回到窗口底边。窄栏标题与保存状态左对齐，预览工具栏下方空间随窗口调整。
- [x] 真实浏览器回归覆盖 1424×1067 单栏、双栏和两种窄屏，检查纸张及长表单独立滚动、底部工具和页脚可见以及页面切换。恢复旧样式会重新触发相应断言。
- [x] 25 项布局、预览、编辑跟随及打印相关测试通过。Web 与桌面构建通过，相邻 BetterMe.app 的原生窗口在 1424×949、写作助手展开时实测预览画布 570 像素，翻页与切回预览正常。在 320 像素的英文界面，按钮能够操作，但换行占用较多纸张空间。浏览器验收图在 output/playwright/resume-preview-layout-20261121/。

## 按简历发现招聘公司与官网岗位 · 2026-11-21

- [x] 岗位地图和简历岗位推荐可按方向、主次技能、地区与工作偏好查询，企业公开招聘系统与网页搜索均在用户发起后读取。结果显示招聘方、职位原文、来源开放状态和出差证据，支持的招聘系统可按公司启用采集。
- [x] 使用独立索引走通浏览器搜索、收录 Polymer Capital China 上海后端岗位、确认启用公司来源及刷新。刷新后索引含 8 个公司岗位，同一后端职位只有一个岗位编号。另以中国地区查到 WATI.io 深圳岗位，猎头代招保留为线索。
- [x] 来源适配包 330/330；岗位服务 361 通过、3 条件跳过；既有简历推荐与岗位地图相关 Web 测试 122/122、新发现面板 7/7；全仓类型检查 16/16，Lint 通过。公司来源优先、岗位优先及并发三种收录顺序均验证去重。
- [x] Web 与桌面构建 9/9，已刷新相邻 BetterMe.app。安装位置用临时账号在原生窗口实际搜索苏州 C#，返回 3 条待核实线索、零条已核对职位，界面准确呈现该次覆盖。
- [x] 新浏览器用虚构简历从「更多简历操作 → 寻找匹配岗位」选择第二个目标方向并进入发现。目标方向、苏州市、主技能 C# 以及 Python、Vue、React 均按当前简历带入，调整条件前未发起公网岗位搜索。

## Agent 可靠性最终验收 · 2026-11-20

- [x] 已按用户授权提交相关 78 个文件并推送 `4e0c2e67fe5548c4439b9f4648346c10eab4d94d` 至 `origin/agent-os`，远端 SHA 一致。Actions run `44749994563` 已触发，当前执行中。
- [x] 正常文字简历入口默认采用完整字段清单及本人事实确认，Host 保持原句、绑定当轮问题及字段校验，安全处理重复选材、重复成稿编号和上下文截断。最终全部三组、六轮真实 Gemma、12 次模型调用通过，最高单次输入 912 Token。每组保留原稿及两份独立版本，重启后读回一致。详见 `output/resume-revisions-v2-verified-20261120/`。
- [x] 三个实际合成项目的原文核对共六处有效原句、三项推断及三项未知，未选干扰材料保持隔离。源码哈希一致的最终项目回执包括 24/24 有结果且成功的工具操作与 6/6 实际模型 Token 回执。八文件跨一般 Top-6 原句检索、人工确认重读和失败记录专项均绿。
- [x] 裁判升级为逐断言和引文组判断，12 条校准、12 条保留集按最终规则重算，另有 8 条最终确认样本实际推理。组合判读 32/32，原模型 25/32，24 个负例零误自动通过。自动通过证据仅 3/8 支持样本，保留独立审核。原始失败和重放结果均留档。
- [x] 全仓复验主组 5,301 通过、20 条件跳过，PDF 1/1、简历质量 88/88。最后去重复逻辑后最终专项 84/84、类型 16/16、双端构建 9/9、Lint、桌面 24/24、运行时 13/13 通过。隔离浏览器正常走完选材、确认、保存、重启与版本核对，脚本提供商 2 次调用、1 份回执。已同步相邻 `BetterMe.app`，完整校验及安装包烟测通过。报告与原始回执见 `docs/reports/agent-reliability-closure-2026-11-20.md`。

## Agent 执行、知识与评测 · 2026-11-20

- [x] 同名项目独立回归覆盖同账号与工作区、相同标签和文件名、不同项目标识；越权读取及跨项目引用均遭拒，两份确认和各自来源在重启后仍精确对应。相关专项 37/37，见 `output/agent-modules-20261120/follow-up-boundaries.tap`。
- [x] 同一合成仓储案例跨四个真实 Host 进程，经暂停、强制终止、恢复和重复确认，最终取得四条证据及唯一回执，工具 5 成功 / 1 预期权限拒绝。暂停、撤权和会话过期的迟到结果均未写入。
- [x] 项目检索加入本机稀疏向量余弦，原文替换后排除旧引用，界面能展开每条结论的出处。可控模型验证两条文件第 2 行的原句、一条推断、一条未知，重启后仍能核对已确认版本。
- [x] 正常项目任务显式核对原句时，把当前有效材料的行交给模型选择，Host 在采纳前逐条重读并构成事实记录。真实 Gemma 普通和长上下文配置各经两次模型调用取得两条原句，并把上线收益保留为未知；此前两个自由撰写配置的失败回执单独保留。
- [x] 仓储题两种真实权重、两份 Prompt、两版检索的 8 格均已采集和离线复核。最终 2/8 完整通过，共 2,716 输入 / 1,392 输出 token，实付未知。收据和独立样本规划见 `docs/reports/agent-runtime-knowledge-evaluation-2026-11-20.md`。
- [x] 真实仓储任务两种上下文的执行器与输入文件哈希均已对齐交付源码。主测通过 5,293、条件跳过 20，简历评测 85/85，桌面 24/24，运行时 13/13；安装包完整摘要 `d806d9a8b790603903167096c9dec2d1d83114035a43db3b98bbb1f6031c9373`，候选及安装位置各一次隔离启动通过。本机两级回退位置见 `output/agent-modules-desktop-evidence-20261120/verification.json`。

## 简历 Agent 可靠性评估 · 2026-11-20

- [x] 两轮定向修改用真实执行器和临时存储读回原稿、两份岗位版和证据。七个反例覆盖漏选技术字段、跨字段与跨岗位引用、编造数字和越出单句的变更；修复了单处改写夹带乱序或重复仍能进入待审批的问题。
- [x] 冻结 12 条合成评审案例。本机 Gemma 一次性校准，全体吻合 5/12，可用判决 9/12，不能直接通过的九条中仍误放两条。可在 `output/judge-calibration-20261120/` 离线重算。
- [x] 本机模型经正常 Host 两次推理，首轮只改 Redis，漏引原简历句导致停止；读回仅原版，未写回。见 `output/resume-intent-local-20261120/observation.json`。
- [x] 原五例云端归档离线重算，4/5 可冻结、1 失败、0 工具调用，未采集实付。新增配置模型的逐次时间及已知 token 回执和可选费率估算，历史缺项仍未知。阶段结果见 `docs/reports/resume-agent-reliability-2026-11-20.md`。
- [x] 全仓主组 5,274 项通过、20 项条件跳过，独立 PDF 1 项通过，最终简历质量 80/80、桌面 24/24、运行时 13/13。Lint、16 项类型任务、9 项网页与桌面构建通过。V7 的旧来源评审四份原件离线重建后逐字节相同。本轮变更在本地工作区。

## 四阶段集成与推送 · 2026-11-20

- 第一阶段 `7564c43` 已在 CI #267 全绿，恢复档案的真实浏览器下载与恢复进入常规回归。
- 第二阶段按岗位冻结快照、原句和能力编号记录本人贡献，兼容旧条目；工作材料与独立复测可分别核对、撤回和回放历史。
- 第三阶段 Chrome 180 条合成岗位、20 轮三批返回的首批 P95 47ms、完整 P95 126.4ms、取消 P95 5.3ms；三个方向采用相同候选和不同工作偏好。任务统计采用实际状态，101 项冷扫描期间暂停仍能执行。移动端真实测试 390px。
- 第四阶段实际行动和反馈明确确认，历史建议保存当时的岗位及已核对证据和正式版本；匿名样本逐条同意、撤回、按复测唯一性去重。14/14 个冻结合成决策标签相符，真实招聘反馈尚未收集。实际 Chrome 验收授权、时间精度、历史与下载。
- 推送前全仓 5271 通过/20 跳过、PDF 1/1、简历质量 64/64；后续机会/时间/入口回归及类型、Lint、双端构建、Golden Flow 均通过。相邻 macOS arm64 App 的 627 项网页、261 项配置和 6 项运行时资源与构建一致，隔离启停及签名验证通过。回执 `output/phase4-packaged-arm64-final-u4vq1ya0/install-receipt.json`。
- 提交 `6890c05` 已正常推送至既有 `agent-os`，远端 SHA 一致。最终提交的本机复跑主组 5273 通过、20 跳过、PDF 1/1、简历质量 64/64。CI #268 全部成功；Windows / Edge 主组 5277 通过、23 条件跳过，旧失败用例 ok 674、新恢复下载 ok 4016、PDF 1/1、简历质量 64/64、runtime 13/13、desktop 22 通过/2 跳过，四平台包、Linux 构建与 Docker 成功。本地研究、评测材料和未提交记忆文件保留。

## 恢复档案回归与第二阶段证据闭环 · 2026-11-20

- [x] 恢复档案加入常规浏览器回归。真实点击下载，核对损坏文档与 IndexedDB 草稿的中文及 CRLF 字节，再使用文件选择器恢复。覆盖有主简历和空主工作区两种情况。
- [x] JD 中英文行内标题及同一行多个分节提取原文范围。新增条目使用原文位置 ID，后续旧条目的编号和语义保持，旧计划及练习可读。能力 ID 按冻结 JD 快照、条目与原句确定，与目标名称无关。
- [x] 同一岗位要求可关联本人贡献明确的工作成果与 Host 已保存的独立换情境复测。否定、自述、示例、重复副本和实施冒充设计进入回归。未达标及仅记录的复测不增加推荐覆盖。
- [x] 撤回追加新状态，实时建议与岗位推荐读最新有效结果。历史岗位版本和原关联可以查看，恢复同一简历的旧快照不会复活撤回记录。真实 Chrome 使用合成账号完成关联、逐一撤回和重开。
- [x] Node 24.21.0 主测试组 5,255 通过、20 条件跳过，隔离 PDF 1 项、简历质量 64 项、桌面 24 项及运行时 13 项通过。Lint、类型 16/16、双端构建 9/9 通过，macOS arm64 隔离打包启动退出烟测通过。全仓重跑前清理可重建缓存，并隔离并行机会复盘面板误用的来源标记；最终全仓零失败。

## 简历编辑中针对岗位选一条经历 · 2026-11-20

- [x] 在原编辑器按岗位要求比较当前简历与本人勾选的备选材料。必要时只问一次，保留原稿、拒绝或另存岗位版由本人决定；跨项目材料按原来源展示。
- [x] 六个开发案例、三个预先冻结的留出案例对照普通润色。本机模型评测实际取得 29 个回答，逐项记录有效替换、正确保留、错选、漏选及无法保存的输出。证据和复现方式见 `docs/reports/resume-replacement-comparison-2026-11-20.md`。
- [x] 用实际桌面导出验收重建一例独立脱敏事件，本机初选找回可由成品核实的经历，普通润色和可选模型复核均保留原句。另计 2 次模型请求，全部基准共 31 次。
- [x] 修复真实模型返回问候语、快速切版误报保存待核对及 PDF 页边带入桌面底色。最终双端构建 9/9，Chrome 以本机初选和真实模型复核分别跑通。Electron 45.2.3 实际关窗重开，MD 两次相同，Word/PDF 核对正文和归属。桌面回执在 `output/desktop-replacement-qBmb0Hc6/run-suDyvZ/checks.json`。
- [x] 本地 macOS arm64 桌面包已同步到相邻的 `../BetterMe.app`，614 项网页资源与构建核对，临时配置启动和退出通过。交付回执在 `output/replacement-packaged-arm64-srsz5Amq/`。

## 面试复盘与练习回写 · 2026-11-20

- [x] 原问题、验收标准、安排、材料核对、练习版本、隔日复测、自评及后续面试观察按当前账号及简历条目保存。
- [x] 在独立版本上完成 52 项专项回归，最终来源授权规则 15 项复验通过。Chrome 完成三条路径，macOS Electron 同账号恢复并重开原问题与同一练习。本机 Gemma 实际生成两题并完成两轮模拟提交，24 小时间隔由测试时钟推进。双端构建 9/9，macOS arm64 体验包的 626 项网页资源校对和独立启停通过。未发布。

## 从岗位原句核对证据与安排复测 · 2026-11-20

- [x] 网页和桌面的岗位研判与 JD 导入可打开同一条要求，选择工作材料、核对本人贡献、撤回，并将所选原句交给训练。2,000 份合成 JD 对照中，10,068 个旧条目的编号、内容和分类一致，新增原文位置可以截回对应原句。证据见 `output/playwright/career-evidence-ui-20261120/`。
- [x] 用临时账号在 Chrome 和原生 Electron 验证关联、刷新、撤回、重开、历史查看与选择重复原句的第二处。390×844 下输入区和操作按钮在首屏可触达。独立验证换情境条件、复测查阅首练后保留受助状态和两份历史成果，见 `output/playwright/career-retest-evidence-20261120/career.json`。本轮使用固定的模型回应。
- [x] 岗位推荐支持目标方向和工作方式，区分缺少材料和已核对要求。180 条合成候选、本机 Chrome 20 轮热数据测试，推荐卡片出现 P95 35.1 毫秒，8 轮取消反馈 P95 5.3 毫秒。数据来自 `output/playwright/requirement-ranking-20261120/result.json`。机会详情可记录行动理由、当时的岗位与简历材料、反馈来源。
- [x] 本地运行时 13/13、桌面 24/24，合成账号的注册、简历编辑、实际 DOCX 下载、岗位对话、朗读与工作区切换通过，浏览器页面异常 0。全仓主组在机器磁盘空间不足时中止，这一轮未取得整组通过的结果。
- [x] 跨文档恢复曾使过去的支持判断复活。修正后，Chrome 实测同文档恢复、A→B→A 后重载均保持撤回；同一浏览器的另一个账号和恢复空间没有串用记录。支持数由 1 降到 0，旧版内容可查看。修前、修后结果在 `output/playwright/evidence-history-20261120/`。当前分支 Lint、全仓类型 16/16 和双端构建 9/9 通过。简历质量组 63 项首轮通过，余下 1 项超时后单独重跑通过。
- [x] 本地 Apple Silicon 桌面开发包装在 `output/desktop/career-evidence-20261120-pwq3mvz1/BetterMe.app`，同目录含资源清单和独立启动回执。标准打包遇磁盘不足后，使用同版 Electron 外壳的独立副本和冻结的工作区构建资源重新打包；627 项 Web 资源、4 个桌面入口和本地签名已核对，应用可启动并正常释放运行时。沿用 1.2.0 版本号，未公证或发布。

## 第一阶段可靠性修复 · 2026-11-20

- [x] Agent 分析按岗位快照和实际共享的简历材料关联。A→B→A、迟到结果、按岗位恢复对话与未发草稿、过期采用回执均有回归。浏览器推送等待确认并保留导入前草稿，开始分析或重开后可恢复。
- [x] 在 IndexedDB 读取后核对当前工作区版本，避免初始化示例遮住另一窗口保存的内容。恢复档案下载本空间原始记录，损坏正式版不再屏蔽时间较早的有效草稿。
- [x] 岗位读取线程失效时健康检查返回 503，健康写入继续，读取线程恢复后旧游标过期。用实际 SQLite 和线程退出验证故障、写入回执与恢复。
- [x] 将委员会测试的 HTTP 期限改为完整夹具期限并记录路由错误；旧夹具用 10.2 秒的真实回环请求延迟复现空 ERR_TEST_FAILURE，修后相同延迟通过。
- [x] 本地 Node 24.21.0 全量主组 5,197 通过、20 条件跳过，独立 PDF 1 项、简历质量 64 项、桌面 24 项、运行时 13 项通过。Lint、16 项类型任务、9 项双端构建通过；独立 Chrome 验证推送、导入、重开、恢复与原始字节下载，独立 macOS arm64 打包副本烟测通过。
- [x] 只提交第一阶段的 13 个业务及测试文件，已确认远端 `agent-os` 为 `7564c439bfc2602fdb33a179a3dea355c399c054`。Actions #267 全部检查成功，Windows / Edge 日志确认旧失败用例 `ok 666`，Windows x64 打包通过。该分支发布步骤跳过。

## 核心模型与 Agent 体验审查 · 2026-11-20

- [x] 盘点九个应用与共享包，形成 15 组问题、源码定位、修复验收标准、四个开源项目对照及四阶段规划。报告与真实 Chrome 的合成岗位首屏截图在 docs/reports/career-core-and-agent-review-2026-11-20.md。
- [x] 本地全仓主组 5,186 通过、20 跳过，隔离 PDF 1 项、简历质量 64 项、另跑推荐 24 项、类型检查和 Lint 通过。远端同提交 Windows / Edge 作业失败，其余六项构建、打包及 Docker 作业成功。

## Atlas Cesium 场景优化 · 2026-11-19

- [x] 2026-11-20 提交并推送 `b9c5e77` 至 `origin/agent-os`，远端 SHA 一致。推送前 29 项地图专项测试通过，范围限定为 15 个相关源码和测试文件。GitHub Actions #44646934360 执行中。

- [x] 正常岗位地图入口重新使用 `AtlasMapViewport`，工作地图、三维地球、授权实景复用查询与选择；相机重置保留健康引擎，在加载失败时可重试。
- [x] 地理格网聚合保留全部来源 bucket 与真实锚点，街道尺度回到精确坐标，缩放迟滞和增量同步减少标记上传。15,000 独立来源坐标的专项数据在城市缩放时聚合为 12 个标记。
- [x] 隔离浏览器 5,000 岗位/1,250 来源坐标显示 15 个标记，15,000 岗位/2,500 来源坐标显示 25 个标记。地址聚合点选、近街区放大与跨引擎往返、真实本地 GLB 瓦片加载、道路底图不可用回退均实测；390px 触屏的控制区与配置/地址抽屉可用。未访问外部瓦片服务、未读取真实岗位或简历。回执 `output/playwright/cesium-optimization-2026-11-19/`。
- [x] 3D 画质在移动中适当降低像素比例和瓦片精度，静止后恢复。来源授权与凭据在当前页面内存保留，真实瓦片可见状态与连接状态区分；支持独立的周边企业定位及手动区域扫描。
- [x] Lint、16/16 类型任务、9/9 双端构建、主组 5,186 项通过 / 20 项跳过、隔离 PDF 1 项与简历质量 64 项通过，桌面 24 项与运行时 13 项通过。最终同步安装资源 630 项，摘要 `0d7058028dafe0a284d08195bca4b2f68d3cd4d49c0b305d02b3019d64b58d31`，隔离 Electron 主进程、preload 及登录页烟测通过。

## 换情境复测后的下一练 · 2026-11-19

- [x] 提交并推送 `4d9ef79` 至 `origin/agent-os`，远端 SHA 一致。远端 CI 结果待核验。

- [x] 更新 README，整合职业任务绑定、通用练习、开放作答点评和换题推荐的功能说明与运行边界。

- [x] 启动当前开发版本，Web 与 Agent Host 及岗位索引均完成健康检查；侧边打开请求已提交。

- [x] 复测期间在 Host 隐藏首答、点评及旧练习来源。主动查看首练和试算分别记账，提交后恢复历史。尚未到复测开放时间的旧练习在首次访问时可启用跟踪；已到期的旧记录保守标为独立性未记录。
- [x] 首答、复测前后改写及换情境作答绑定实有证据和题目版本，Agent 选择扩展、补弱或独立再验，逐条说明理由。采纳后直接生成下一题，关联原职业任务，重开无自动推理。职业成果保存推荐时形成新的只读快照。
- [x] 本机模型用同一首答和改写对照不同复测表现，实测独立迁移、重犯错误、受助、无改写、代码用例及先前点评引文。隔离网页和 Electron 走过首答、改写、异题复测、采纳与生成新练，职业页另用合成作者验证受助路径及显式保存。验收位于 `output/playwright/transfer-coach-2026-11-19/`。
- [x] 验证了继续两轮后保留长期职业目标和当前专项目标，用本轮作品构建第三份练习。修正纯写作题冻结场景时的材料截断，真实新题保留每个待确认事项和业务依据。最终跨端验收复用此前本机生成的父题，绝对时钟在临时账户快进 24 小时，推荐及子题实时生成。
- [x] 最终全仓主组 5,178 项通过、20 项跳过，独立 PDF 1 项与简历质量 64 项通过。Web 定向 54 项，桌面 24 项，运行时 13 项，类型检查 16/16、双端构建 9/9、Lint 通过。已装 BetterMe.app 的 623 项资源与最终构建逐文件相同，摘要 `f9abd503df77f6270aff673bf4671b98391fc88ce3ae106cd3d16215971acc07`。

## 开放作答的点评与本人改写 · 2026-11-19

- [x] 用户选择具体小题并核对共享内容后，本机模型引用原答给出一条点评。Host 核对原句、题目和模型版本，旧请求、重复提交和跨账号响应不能改写现有记录。
- [x] 保存修改前可对照原答。根据本人改写继续练时带入所选作品和对应建议，保留受助标记。职业任务每次主动保存一份成果，旧提交及旧评语可以分别查看，同一内容重复保存只占一份。
- [x] 本机模型真实验证英语进度说明、主谓一致与软件设计取舍。实际浏览器请求点评、Electron 保存改写并从改写发起下一轮诊断；另以替代模型从 JD 入口验证两份冻结的任务证据。合成验收产物在 `output/playwright/writing-coach-2026-11-19/`。
- [x] 新建纯写作题的首练、换情境复测各自生成完整的练习建议，并用本机模型复验。Web、桌面构建 9/9，类型检查 16/16，Lint 通过。最终定向 Host 39/39、Web 46/46、桌面 24/24、运行时 13/13。阶段全仓单测主组 5,159 通过、20 跳过；另有隔离 PDF 1 项、简历质量 64 项通过。最终界面与生成提示的细调另有定向回归。
- [x] 相邻 BetterMe.app 已同步 623 项构建资源，摘要为 `69ed39df1b2058fd2652639071337123bec293bbe1a0fc5d2a9e748ebfad3794`，安装资源及 Electron 主进程、preload 和登录界面均经隔离验证。

## 通用练习生成与按原答继续练 · 2026-11-19

- [x] 在现有工坊接受自由目标、可选的卡点和职业任务，按动作设计互动，不需为新学科写分支。用户可在生成前纠正动作组合。保留历史练习与免模型示例。
- [x] 生成两轮新材料，程序按题面核对约束或真实函数输出，开放回答保存为参与记录。保留选择前的目标、实际原答、提示、题目版本和下一步，跨账号、错版本和生成中撤回原题均已覆盖。
- [x] 本机 Ollama 使用合成数据验证海洋观测排序及定量推断、JavaScript 函数和英文工作写作；Web 和 Electron 验证入口、改练法、提交、保留结果和选择反馈继续练。回执位于 `output/playwright/studio-2026-11-19/`。版本仅在本机工作区及相邻 BetterMe.app 验证。
- [x] 写作材料在生成后按完整句检查与保存；真实本机英文首练和复测截图已核对。全仓回归主套件 5,147 通过、20 条件跳过，独立 PDF 1 项和简历质量 64 项通过。最后的英文文案改动后重新验证了 Host 28 项、真实本机出题、双端演练、桌面构建及已安装资源。最终本机应用资源摘要 `91ce4923f050cb82f325789ca6a32c1468b2bf423f820ee891aed9be61036ae5`。

## 职业学习与训练证据闭环 · 2026-11-19

- [x] JD 正文入口及岗位差距原句可进入学习方案，明确选择已确认目标、计划版本、任务、能力目标和验收条件；冻结岗位正文、来源及摘要。
- [x] 本机 Agent 按已确认关联诊断、设计练习；新增乐观并发与库存/配额扣减的受控模拟，两种相反业务结果须成立，生成纯函数通过 QuickJS 与独立用例复核。
- [x] 首练与隔日换题冻结题目及版本，保存原答、提示使用和实际反馈；完成态保留已核对原版本，复盘证据含生成来源及校验详情。计划替换与跨窗口变更用明确版本核对；重复保存幂等。
- [x] 真实本机 `gemma4:e2b-it-qat` 合成验收通过，模型 3 次调用、7 组编译与沙箱校验、不同情境首练和复测。Host 定向 13/13；最终 Web 定向 51/51；桌面 24/24，运行时 13/13。隔离浏览器与 Electron 跨端关联真实 Host，首轮使用提示、后轮独立核对，复盘记录同一任务，零页面异常。
- [x] Lint、类型 16/16、双端构建 9/9、本机 BetterMe.app 623 资源同步和已装渲染器烟测通过；保留同步脚本校验的回退版本。持续运行的真实用户应用及账号未操作。
- [ ] 后续扩展真实 C# / 项目执行、资料阅读版本关联和跨岗位能力证据汇总；本轮没有运行全仓单测或跨平台发行门禁。

## agent-os Windows CI 收口与 Vercel 诊断 · 2026-11-19

- [x] 从 Actions #263 确认 Windows 全量测试的两处失败。岗位索引夹具改用平台路径解析，架构发布夹具使用整套请求期限和路由诊断，保留原隐私断言。
- [x] 两项问题在隔离环境复现并转绿，相关 21 项和本地全量通过。推送 `a65a464` 后，Actions #264 整轮成功。Windows 并行主套件 5,128 通过、0 失败、23 条件跳过，运行时 13/13，桌面 22 通过、2 条件跳过。Linux 构建与 Docker 检查、四平台桌面打包均成功。
- [x] 核对 Vercel 两次构建：两次提交的 `packages/core`、`Dockerfile`、`.dockerignore` 内容一致。以原始 Git 树重放 Buildah 的目录裁剪，复现两组 TS2307，保留完整源码的对照编译通过。根因在默认排除与通配符例外组合导致的子目录跳过，Vercel 构建配置修复尚未验收。

## 本地审查 P1/P2 修复 · 2026-11-19

- [x] 桌面网关和岗位浏览器共用代理实例。招聘浏览器路径写入桌面私有目录，隔离 Chrome 只使用本次启动获得的调试端口。
- [x] 桌面退出等待各服务收尾，Agent Host 先关闭计量来源再写入用量。同步脚本仅轮换验证完整的自有备份，保留旧备份和未完成目录。
- [x] 已配对的扩展和书签桥接可通过桌面网关。Ollama 不可用时不派送生成请求。
- [x] 退出会话或切后台时关闭自动朗读。DOCX 提供带照片的明确选项，工坊仅在打开时读取任务概览，保存过的旧 Vork 壁纸路径继续可用。
- [x] Lint、类型及双端构建通过。主单测 5,124 项通过、20 项条件跳过，隔离 PDF 1 项及简历评估 64 项通过。桌面 24 项、运行时 13 项、端到端 6 步和 macOS arm64 隔离打包启动与退出验证通过。
- [x] 本机 BetterMe.app 同步 623 项构建资源并生成完整备份。

## P0 回归修复、桌面/XSS 安全收口、资源瘦身与 CI 加固 · 2026-11-19

- [x] 修复 `apps/web/tests/atlas-workspace.test.tsx` 相对导入 hook，使 `AtlasJobDetailPane` 场景下 89/89 用例全部通过；修复 `apps/web/src/lib/agent-guide.ts` 的 `beacon.innerHTML` XSS 风险并补充 `apps/web/tests/agent-guide.test.ts`。
- [x] 加固 `apps/desktop/src/main/index.ts`（`trusted(event)` 主框架来源校验 + 严格 `http/https` URL 校验 + 统一 `explainHud` 提示，同步加强 `isolated-qa.test.cjs` 拒绝非信任调用断言）与 `apps/desktop/src/main/hud-window.ts`（启用 `sandbox: true`、`webSecurity: true`，清除硬编码虚构 RCS/4.2x/FB-02 指标话术与 `innerHTML`）。
- [x] 压缩 `icon-atlas.png`（`1.7M → 84K`），清理 10 张第三方动漫壁纸与缩略图及 `preset-wallpapers.ts` `anime` 分类，`vork_*.png` 转 JPEG 并压缩其余壁纸（`wallpapers/` `55M → 14M`，`apps/web/dist` `135M → 92M`），`DesktopShell.tsx` 增加壁纸 `onError` 安全降级。
- [x] `AutopilotNodeInspector.tsx` 增加「监控与快捷入口 / Monitor & shortcut」标识；`scripts/verify-golden-flow.mjs` 与 `.github/workflows/ci-pages.yml` 在 `CI=true` 缺少 Chrome/Chromium 时直接报错阻断。
- [x] 第九轮全仓最终门禁通过（Node 24.19.0）：`pnpm lint`（0 warning）、`pnpm typecheck`（16/16）、`pnpm desktop:build`（9/9）、`pnpm test:desktop`（23/23）、`pnpm test:runtime`（10/10）、`pnpm desktop:smoke`（`rendererMounted: true`）、`pnpm test:golden`（5 步闭环 + `resume-zh-Lin Golden Flow.docx` + `spokenUtterances: 1`，0 `pageErrors`）、`pnpm test`（隔离 PDF `1/1` + 575 文件主单测 `5,117` 通过 / `0` 失败 / `20` 条件跳过 + `test:resume-quality` `64/64`），`BetterMe.app` 624 资源同步通过（`installedHash: 5276e0d8d7204b5a3cb757ba1f009f5e9b5be427ffc4e9ce9a5080d15a1614ee`）。

## 5k/15k 规模压测全绿与超大工作区模块拆解 · 2026-11-18

- [x] 修正 `apps/web/tests/atlas-snapshot-sync-scale.test.ts` 对 `jobs.sync-pages` / `jobs.baseline-page` 的字节统计，6 个规模/投影/富化专项基准测试文件 `43/43` 通过（15,000 岗位热查询 `0.62–1.97 ms`）。
- [x] `AutopilotStudioWorkspace.tsx`（`2,027 → 1,935` 行）抽离 `autopilot-pipeline-mappers.ts`；`AgentWorkspace.tsx`（`2,415 → 2,278` 行）抽离 `AgentEmptyPromptCards.tsx` 与 `AgentActiveJobHeader.tsx`；`AtlasWorkspace.tsx` 抽离 `AtlasEmptyJobList.tsx` 与 `AtlasJobDetailPane.tsx`。

## 主包压入 500 kB、Kernel 拆层与 5 步端到端对话/朗读全链路 · 2026-11-18

- [x] `App.tsx` 将 `AgentCompanion` 改为 `React.lazy`，配合 `vite.config.ts` 拆分 `vendor-yaml`/`fact-editor`/`desktop-shell`/`agent-sidebar-shell`/`better-me-opportunities`，`App-*.js` 降至 `456.69 kB`（gzip `156.47 kB`）、`App-*.css` 降至 `178K`。
- [x] `apps/agent-host/src/kernel/service.ts` 抽出 `kernel/kernel-helpers.ts`（`205` 行纯工具）；`AtlasWorkspace.tsx` 抽出 `AtlasPrimarySearchBar.tsx`。
- [x] `scripts/verify-golden-flow.mjs` 升级至 5 步全链路：覆盖本机账号注册、姓名编辑导出 DOCX、系统设置本机模型配置与来源切换、提交样本 JD 并发送真实对话、模型回复与自动本机朗读触发（`spokenUtterances: 1`，`pageErrors: 0`）。
- [x] 第七轮全仓最终门禁通过（Node 24.19.0）：`pnpm lint`（0 warning）、`pnpm typecheck`（16/16）、`pnpm desktop:build`（9/9）、`pnpm test:desktop`（23/23）、`pnpm test:runtime`（10/10）、`pnpm desktop:smoke`（`rendererMounted: true`）、`pnpm test:golden`（5 步闭环 + `spokenUtterances: 1`，0 `pageErrors`）、`pnpm test`（隔离 PDF `1/1`、574 文件主单测 `5,116` 通过 / `0` 失败 / `20` 条件跳过、`test:resume-quality` `64/64`），`BetterMe.app` 644 资源同步通过（`installedHash: 75f2a279...`）。

## 零 `as any` 收口、Vite 分包与黄金链路进 CI · 2026-11-18

- [x] 清零生产源码全部 `21` 处 `as any`（覆盖 `MapLibrePrototype.tsx` 13 处、`file-parsers.ts`、`AtlasWorkspace.tsx`/`card-badges.ts`、`DesktopSettings.tsx`、`resume-prefill.ts`、`agent-host/src/server.ts` 与 `office-address-provider.ts`）。
- [x] `package.json` 接入 `"test:golden"`，`.github/workflows/ci-pages.yml` 在 `pnpm build` 后自动执行；`verify-golden-flow.mjs` 精确定位「中文姓名」编辑并核验 `resume-zh-Lin Golden Flow.docx` 真实导出。
- [x] `apps/web/vite.config.ts` 新增 `manualChunks` 拆分长缓存底座 chunk，`App-*.js` 降至 `961.81 kB`、`App-*.css` 降至 `342K`；从 `AtlasWorkspace.tsx` 抽离 `atlas-live-harvest-notice.ts`。
- [x] 全仓最终复验通过（Node 24.19.0）：`pnpm lint`（0 warning）、`pnpm typecheck`（16/16）、`pnpm desktop:build`、`pnpm test:desktop`（23/23）、`pnpm test:runtime`（10/10）、`pnpm desktop:smoke`（`rendererMounted: true`）、`pnpm test:golden`（`resume-zh-Lin Golden Flow.docx`，0 `pageErrors`）、`pnpm test`（隔离 PDF `1/1`、574 文件主单测 `5,116` 通过 / `0` 失败 / `20` 条件跳过、`test:resume-quality` `64/64`），`BetterMe.app` 629 资源同步通过（`installedHash: 1a3fa296...`）。

## 搜索模块化、地图拆解、按需拆包、每会话自动朗读与黄金链路验收 · 2026-11-18

- [x] `apps/web/server/jd-live-batch-search.ts`（`2,151 → 396` 行）拆分为 `jd-live-search-cards.ts`（`1,095` 行）与 `jd-live-cdp-capture.ts`（`731` 行），保留主模块全量兼容重导出并满足 `noUncheckedIndexedAccess`（`jd-live-*`/`jd-search-api`/`jd-linkedin-streaming` 74/74 通过）。
- [x] `AtlasWorkspace.tsx`（`2,521 → 2,351` 行）拆出 `AtlasQuickFilters.tsx` 与 `AtlasSettingsModalBody.tsx`；`ResumePreview.tsx` 动态加载 `docx-export`，`App.tsx` 懒加载 `ImportSourceReview` 与 `ResumeDesignPanel`。
- [x] `AgentSpeechControl.tsx` 新增 `useSessionAutoSpeech` 与 `AgentAutoSpeechToggle` 接入 `AgentCompanion` 与 `AgentWorkspace`（默认关闭、仅当前会话生效、不重放历史记录），补充 `apps/web/tests/session-auto-speech.test.tsx`。
- [x] 新增隔离 Playwright Golden Flow 验证脚本 `scripts/verify-golden-flow.mjs`，实测通过本机账号注册、FactEditor 与预览实时同步、DOCX 真实下载与 AI 顾问示例 JD 提交及自动朗读开关切换（0 pageErrors）。
- [x] 全仓最终门禁通过（Node 24.19.0）：`pnpm lint`（0 warning）、`pnpm typecheck`（16/16）、`pnpm desktop:build`、`pnpm test:desktop`（23/23）、`pnpm test:runtime`（10/10）、`pnpm desktop:smoke`（`rendererMounted: true`）、`verify-golden-flow.mjs`（4/4 核心步骤，0 `pageErrors`）、`pnpm test`（隔离 PDF `1/1`、574 文件主单测 `5,116` 通过 / `0` 失败 / `20` 条件跳过、`test:resume-quality` `64/64`），`BetterMe.app` 639 资源同步通过（`03520a51...`）。

## 首屏 CSS 瘦身、桌面强类型、F21 收口与二次模块化 · 2026-11-18

- [x] `apps/web/src/vite-env.d.ts` 新增 `DesktopBridgeApi` 与 `Window.desktopApi` 类型定义，消除 `AutopilotStudioWorkspace.tsx`、`DesktopShell.tsx`、`IdentityGate.tsx`、`ResumePreview.tsx` 的 `(window as any).desktopApi` 强转；`AgentApplyModal.tsx` 与 `autopilot-nodes.ts` (`localizeStudioNode`) 补齐英文双语映射。
- [x] 将 16 个简历纸张/模板主题 CSS 从登录前入口 `main.tsx` 迁移至登录后 `App.tsx`，`index-*.css` 由 `516K` 缩减至 `331K`（保留 `studio-workbench.css` + `studio-materials.css` 顺序不变）；从 `AutopilotStudioWorkspace.tsx` 抽出 `BlueprintMicroChamber.tsx`、`CyberJobCard3D.tsx`（主文件 `2,669 → 2,027` 行），从 `AgentWorkspace.tsx` 抽出 `AgentFitAnalyticsHeader.tsx` 与 `useAnimatedCounter`（主文件 `2,651 → 2,413` 行）。
- [x] 最新全量复验通过：`pnpm lint`（0 warning）、`pnpm typecheck`（16/16）、`pnpm desktop:build`、`pnpm test:desktop`（23/23）、`pnpm test:runtime`（10/10）、`pnpm desktop:smoke`（exit 0，`rendererMounted: true`）、`pnpm test`（隔离 PDF `1/1`、主单测 `5,115` 通过 / `0` 失败 / `20` 条件跳过、`test:resume-quality` `64/64`）；`sync-local-desktop-dist.mjs` 已同步 634 个 `BetterMe.app` 资源（`installedHash: caf4dbfe...`）。

## 用量持久化、严格索引对齐与组件模块化 · 2026-11-18

- [x] `apps/agent-host/src/tasks/usage-meter.ts` 与 `server.ts` 新增 per-owner `usage-metrics.json` 私有持久化（启动同步水合、`0o600` 常规文件边界校验、Zod 校 schema、本地跨日自动清空、`150ms` 防抖落盘与 `drain()` `flush()`），补充 `usage-meter.test.ts` 跨重启与跨日重置验证（3/3）。
- [x] `apps/web/tsconfig.node.json` 启用 `"noUncheckedIndexedAccess": true`；完成 `jd-native-edge.ts`、`jd-native-liepin-browser.ts`、`jd-managed-browser-proxy.ts`、`jd-native-boss-expand.ts`、`jd-boss-expand.ts` 及 `jd-cdp-dom-snapshot.ts` 全量边界安全化，通过 `apps/web/tests/jd-*.test.*`（1,053 通过 / 0 失败 / 1 跳过）。
- [x] 拆解 `AutopilotStudioWorkspace.tsx`（3,341 → 2,669 行：`AutopilotAgentSprites.tsx`、`autopilot-nodes.ts`）与 `AgentWorkspace.tsx`（3,497 → 2,651 行：`AgentReplyActionsCard.tsx`、`AgentJdDetailsView.tsx`、`AgentProposalListSection.tsx`、`AgentApplyModal.tsx`），保持现有回归套件与 UI token/IME 约束 100% 兼容。
- [x] 最新全仓门禁通过：`pnpm lint`（0 warning）、`pnpm typecheck`（16/16）、`pnpm desktop:build`、`pnpm test:desktop`（23/23）、`pnpm test:runtime`（10/10）、`pnpm desktop:smoke`（exit 0）、`pnpm test`（隔离 PDF `1/1`、主单测 `5,115` 通过 / `0` 失败 / `20` 条件跳过、`test:resume-quality` `64/64`）；`sync-local-desktop-dist.mjs` 已同步 634 个 `BetterMe.app` 资源并自动轮转旧备份。

## 全链路闭环补齐、桌面端对齐与模块化治理 · 2026-11-18

- [x] 新增 `apps/web/server/job-atlas-paths.ts` 跨平台解析 `job-atlas` 数据目录，并在 `nearby-companies.ts`、`company-intelligence.ts`、`atlas-dev-index.ts` 统一使用；确认 `packages/opportunities/src/query.ts` 与 `apps/job-service/src/repository.ts` 复用 `JobQueryIndex` 快照索引缓存。
- [x] 打包桌面端 `runtime-gateway.ts`（`mode === "desktop"`）接入 `/api/network/*` 与 `/api/jd/*`（`jd-desktop-bridge.ts` + `dist/runtime/jd-middleware.mjs`），Docker 模式保持 `501`；桌面端默认首页切换为 `/?workspace=resume`，新增 `desktop:export-pdf`（`webContents.printToPDF`）原生导出通道并接入 `ResumePreview.tsx`。
- [x] `App.tsx` 恢复 `CareerInventory` 完整入口与 `ResumeWritingCopilot` 联动，拆分重型工作区与弹窗为 `React.lazy` 懒加载（主 `App-*.js` 缩减至约 1.1 MB）；`docx-export.ts` 支持本地 `data:image/*` 头像内嵌并保持远端阻断。
- [x] `AutopilotStudioWorkspace` 接入真实 `AgentTaskKernel` 任务遥测与 `/api/v1/agent/usage` 模型用量（`autopilot-telemetry.ts` / `AutopilotNodeInspector.tsx`），提取 `atlas-filter-presets.ts` 与 `maplibre-styles.ts`。
- [x] `apps/agent-host` 新增 `tasks/metered-adapters.ts` 将 Capabilities、Coding Sandbox、TrainingKits、pdf2zh 翻译与 CareerStudio 本地调用纳入 `ModelUsageMeter`；修复 `VorkStudioCard.tsx` 卸载未取消异步请求；`sync-local-desktop-dist.mjs` 轮转清理旧 `.unified-agent-app-*` 备份（保留最近 2 个）。

## 安全加固、I/O 性能优化与桌面源对齐 · 2026-11-18

- [x] `vork` 路由收口至已认证 owner 与 `X-BetterMe-Owner` 校验后，移除 HTTP `sceneJson` 注入与共享 `/tmp/betterme-vork`，改为每任务隔离临时目录与串行队列；修复 `vork-client.ts` 鉴权头与 `VorkStudioCard.tsx` 硬编码个人路径/型号回退。
- [x] `capabilities/sandbox.ts` 加固 QuickJS 沙箱为预捕获内建函数 + 间接 `eval` + 源码匹配校验；`identity/service.ts` 增加 `lstat` 元数据缓存与 `lastUsedAt` 落盘节流（10s）并放宽用户上限；`builtin-idp.ts` 改用原子写队列并门控 `auto_subject`。
- [x] `kernel/service.ts` 在 `rootState()` 中引入 `rootIndex` 与 `storeCache` 命中路径，消除任务心跳时的目录文件全量读盘；`server.ts` 懒加载 `runManager`；`runtime-gateway.ts` 在桌面模式下开放 `/api/opportunities/source`。
- [x] 复验通过（Node 24.19.0）：`pnpm lint`（0 warning）、`pnpm typecheck`（16/16）、`pnpm desktop:build`（9/9）、`pnpm test:desktop`（23/23）、`pnpm test:runtime`（10/10）、`pnpm desktop:smoke`（exit 0）、专项测试（55/55 与 206/206）及 `git diff --check`；`BetterMe.app` 598 资源已同步。未执行完整全仓 `pnpm test` 与跨平台 Windows/Linux CI，未删除根目录历史 `.unified-agent-app-*` 备份目录。

## 模型配置与任务提示 · 2026-11-17

- [x] 截图问题已用合成账号复现并修复：模型冲突在授权前解释，保存后可直接进入来源选择；模型列表缺项明确提示，任务额度报错可定位到实际面板。原生模态窗口隔离后台教程，打开测试会定位到结果。
- [x] 完整 Web 设置走通保存到来源选择，Web 与原生 Electron 的隔离冲突场景保留旁批草稿、未新增模型调用。复验证据：`apps/web/tests/one-off-task-http.test.tsx`、`apps/agent-host/tests/task-root-scope.test.ts`、`output/playwright/model-guidance-20261117/`。本人 Key、真实付费生成、正式运行中的任务不在本次验证范围；未发布此片。

## 训练工坊发布与 README · 2026-11-17

- [x] 本人明确授权后，README 增补入口、三类生成方式、模型与费用、账号/沙箱/复测边界；仓库与桌面版本同步准备为 1.2.0，发布说明已创建。
- [x] 功能提交 5afb22b 已普通推送 agent-os，保留原有未跟踪语音研究；本机完整普通套件5,099通过/20条件跳过/0失败、独立PDF1/1、简历质量64/64、类型16/16、零warning lint、桌面23/23、runtime10/10及双端构建9/9通过，598个本机App资源同hash可回退核对/同步，未重启正式服务。
- [x] Actions 44087472335 四平台成品、Docker与生产构建成功，Windows完整普通套件5,101通过/23条件跳过/2夹具失败。真实复现大于两秒Git准备旧断言失败、取消失效新断言失败，以及Vite Windows分支短路径403/规范路径200且.env保持403；仅修测试与前置门，生产文件/预算/权限零diff。
- [x] 修正97997ac已普通推送；Actions 44094307792最终全门成功，Windows普通5,103通过/23条件跳过/0失败、简历质量64/64。arm64因GitHub runner容量取消，单独重跑后原生成品通过；v1.2.0注释标签已普通推送并精确指向同SHA。本机修正后第二次完整普通5,099通过/20条件跳过/0失败及简历质量64/64、双端9/9和App同hash同步再次通过。
- [x] 正式标签Actions 44098811836全发布门成功；v1.2.0于22:27:31正式公开，六项安装包/归档＋四份SHA清单全部uploaded。发布前CI对全部二进制验hash，发布后本机实下四清单，与公开API六项二进制及清单自身摘要完全一致；非草稿/非预发布。说明链接已指向不可变标签；main/Pages与私人资料不动，并行源码修改不带入。回执：`docs/reports/training-workshop-release-2026-11-17.md`。

## 按需训练工坊 · 2026-11-17

- [x] 本机模型按困难组合不同主题的练习；邮件、并行排期走独立验算，开放式练习只核验填写。临时试用/保留/舍弃/24h 换题按账号隔离，未改职业事实。
- [x] 真实本机模型跑通 Web 与原生 Electron 交接、重启恢复与窄屏；定向 82/82、桌面 23/23。报告：`docs/reports/personal-training-workshop-2026-11-17.md`。未做真实用户长期教学评估。

## 本机工作台启动 · 2026-11-15

- [x] 正常启动相邻BetterMe.app，实际桌面界面已显示“欢迎回来”登录页；未操作登录或授权。
- [x] 原Web/Host/岗位/OIDC/Ollama复用，桌面启动器新增127.0.0.1:5173的配套Web监听，原::1:5173保留。带授权Host与岗位/两Web代理、OIDC discovery、Ollama版本、Web入口和App模块均200；没有重启原服务、改账号/数据库/浏览器状态或调用模型。
- [ ] 登录后私人工作区由本人进入；不以启动登录页替代完整业务验收。

## 远端优先本地合并 · 2026-11-15

- [x] 按本人要求在现有agent-os从95256e2快进至39d4174，合入20个远端提交；5个冲突文件及2个依赖旧接口的调用/测试完整采用远端，无冲突本地改动保持未提交，无新分支/新提交/推送。
- [x] 原56个已跟踪改动和60个新增文件保留于stash `86b0f02`；完整hash清单、Git行尾归一化前的vosk.js原始字节及恢复说明见 `<USER_HOME>/Documents/Private/简历/简历Agent/.remote-sync-backup-20261115-Bu8n9q/README.md`，历史stash不动。
- [x] 类型16/16、双端构建9/9、桌面模块23/23、lint零warning及diff检查通过；596个安装资源同hash可回退同步，旧dist为 `<USER_HOME>/Documents/Private/简历/简历Agent/.unified-agent-app-dK85CC/previous-dist`。正式进程、窗口、账号/密钥/资料不动，真实模型调用0。
- [ ] 定向133项131通过/2失败：远端Dock默认透明度与预设文案已改、旧断言未同步；保持远端行为，不改测试掩盖，未声称整仓测试通过。后续功能恢复与UI实测不属于本次代码同步。

## 机会卡片尺寸微调 · 2026-11-15

- [x] 仅针对机会 3D 卡片正面收紧桌面端尺寸：卡片最小高度 330px→250px，正面去除 305px 最小高度，缩小内边距、标题间距、状态区间距及翻面按钮上方留白。
- [x] 620px 以下保留原有移动端 365px 高度与 44px 控件高度，避免窄屏卡片过度压缩。
- [x] Web typecheck、Web lint、双端构建 9/9、桌面测试 22/22、git diff --check 通过。
- [ ] 真实登录后岗位卡页面未完成浏览器截图复核；机会/UI 定向回归存在 2 个本基线失败，与本次 CSS 无关（F17 控件缺失、F21 英文断言不匹配）。

## 全站 UI 审计修复 · 2026-11-14

- [x] 真实岗位与演示指标隔离；关键词规则不再自称模型推理或输出固定置信度；来源与发布时间仍配对显示。
- [x] IME 四路径、导入 dialog、灵动岛计时/激活/未知用量、翻面 inert/焦点、模板回退、单条撤销、资料筛选、Dock 方向键及透明度状态语义修复。
- [x] 任务概览、授权缺项提示、技术详情折叠、紧凑岗位卡及限定工作区共享样式接入；不改私人资料、权限或纸张导出。
- [x] 最终 UI 定向56/56，地图定向4/4，桌面22/22，Web类型检查、全仓lint零warning、双端构建9/9及diff检查通过。构建仍有既有外置Node模块/大chunk提示。
- [x] 后续完整地图大套件89/89：首次120秒截止后，完整重跑198.9秒退出0，不再是仅定向复验。
- [x] 顾问/资料练习/证据一层主导航与四字段状态概览；导航窄屏、独立生产真实组件导入双向Tab/Esc恢复、20模型长列表双视口滚动和长岗位卡CSS两倍缩放通过。隔离证据不代替登录主应用或浏览器原生200%。
- [x] 地图格式、学习主要操作、成长全阶段控制/检查/历史/通知、证据授权与顾问模式扩展英语；成长/学习/证据表面迁移共享令牌，保留纸张与原文。新增6个英文成长阶段回归验证零写入和原文保持。
- [x] 登录门内可恢复懒加载App；访客零工作区加载测试通过，登录控件及模块加载/失败提示双语。本轮关联38/38、Web类型、全仓零warning lint、双端构建9/9、桌面22/22通过；不是全仓测试结果。
- [x] 职业任务配置/授权/预算/审阅/回执/工具/事实/事件与本地服务错误完成双语；本地编码实验台目录/校验/连续修复/候选审阅完成双语及共享令牌迁移。职业任务22/22、编码实验台11/11、Web类型、lint零warning、双端构建9/9、桌面22/22通过。
- [x] 登录装饰地球改为延迟动态导入和30fps更新；减少动态效果、节省流量、自动化、软件GPU及无法确认硬件渲染器均静态降级。身份门4/4、Web类型、lint零warning、双端构建9/9、桌面22/22通过。
- [x] 恢复/备份/旧根账/原文阅读/帮助/外部手工交接/共享额度/登录失败回执完成双语；只读恢复会话迁共享样式令牌。相关最新23/23、25/25、35/35、20/20，Web类型、全仓零warning lint、双端构建9/9、桌面22/22与diff检查通过。
- [x] F21：ProjectUnderstandingPanel（95处）、AgentReaderTools、NativeToolConnections 及共享 `nativeToolStatus`/`agentBaseLabel`（新增可选翻译参数，默认中文，旧调用方不变）完成双语；新增原生连接英语回归。相关58/58、Web类型、全仓零warning lint、双端构建9/9通过。会话原文/模型输出/服务端消息保持原样。
- [x] F21/F23 Autopilot：主工作区、岗位卡、蓝图腔体的界面文案/提示/aria/title 约90处完成双语；岗位阶段名仅翻译显示（`stageLabel`/`stageShort`），存储值仍为中文标识。60处 `isLight`/`theme==="light"` 明暗成对色值（40组）改为 `autopilot-studio.css` 中 `--ap-tone-N` 主题变量，两主题均定义。新增2条回归，UI审计相关88/88、Web类型、全仓零warning lint、双端构建9/9、桌面22/22通过。顺带修复语言切换后节点副标题不更新的 useMemo 依赖。未做浏览器视觉验收。
- [ ] Autopilot 仍保留：演示岗位示例数据（虚构公司与简历，约200处中文）、STUDIO_20_NODES 中2处节点名/副标题中文（`招聘检索`、多内核编排副标题），以及约220处 Agent 品牌色/吉祥物图标色（品牌常量）。F17深层任务浏览器流程、其他历史原文与样式仍待完成。全站200%与macOS实机待验；Linux不能刷新Mac安装包。
- [ ] 5173预览继续暴露；新WebGPU会话曾成功取得中英文登录页及英文截图，暴露的中文失败回执已代码修复；随后刷新同会话再次空页，未把最后改动声称为视觉通过。

## 灵动岛 UI 视觉与交互优化 · 2026-11-14

- [x] 材质与动效对齐顶部玻璃胶囊：深烟色毛玻璃、顶部高光边、4 段均衡波形、平滑宽高弹簧过渡，支持桌面中英文与 `reduceMotion` 偏好。
- [x] 展开面板重排为内嵌双卡片：服务与引擎状态胶囊（绿/黄/红/灰语义标签）、今日 Token 总量英雄区 + 输入/输出双色比例条 + 各模型标签与消耗占比条，去除冗余重复小标题与裸表格。
- [x] 交互修复与回归：首次状态基线不误弹异常横幅、点击岛外或按 Esc 干净回到空闲态；`desktop-shell.test.tsx` 31/31、类型检查、lint 零 warning、双端构建 9/9、桌面测试 22/22 及 847×826 三态真实 CSS 截图通过。
- [ ] 完整登录态页面与 macOS `BetterMe.app` 仍待本机实测；运行中的 Agent Host 需重启一次加载 `/api/v1/agent/usage`。

## 顶部灵动岛与服务状态 · 2026-11-14

- [x] Host 统一任务派送缝新增每账号当日模型用量计量与只读 `/api/v1/agent/usage`；仅 provider 上报 token 计入，未上报的运行时只计调用，不估算。
- [x] 顶部中间灵动岛（空闲/运行中/异常提示/悬停展开）与右侧代理·引擎·模型状态点；不发付费探测，触屏点击、键盘聚焦、Esc 关闭、减少动态效果均支持。
- [x] 类型、lint、计量2/2、Host runtime/task 182/182、桌面壳31/31、双端构建9/9、桌面22/22、diff 检查通过；847px 展开态夹具截图已核对。
- [ ] 正在运行的 Agent Host 需重启才提供新接口；真实登录后页面与 macOS BetterMe.app 未实测。用量在内存中，Host 重启后清零。

## 顶部左右透明玻璃胶囊 · 2026-11-14

- [x] 根据再次提供的截图替代上一版整条磨砂：左右独立圆角玻璃，中央完整透出壁纸；仅菜单栏结构/样式及对应回归断言变化。
- [x] 菜单栏结构/自动隐藏/键盘交互回归、`pnpm desktop:build`、`pnpm test:desktop` 和 diff 检查通过。
- [x] 使用真实CSS的隔离夹具检查1097×826与390×844截图：胶囊布局、背景透出及无溢出；夹具不冒充真实登录后页面。
- [ ] 完整应用自动化浏览器仍有动态模块导入失败；浏览器缺中文字形，真实中文字体/完整交互未视觉验收。macOS BetterMe.app无法在本Linux工作区刷新/实测。

## 顶部菜单栏透明玻璃 · 2026-11-14

- [x] 仅修改顶部菜单栏 CSS 覆盖：深色半透明玻璃、背景模糊、细高光与柔和投影，白字保持清晰；不改布局、壁纸、下拉菜单、业务行为或偏好存储。
- [x] `desktop-shell.test.tsx`、`pnpm desktop:build`、`pnpm test:desktop`、`git diff --check` 通过，Web/Electron 共用本次样式。
- [x] 复用并展示现有 5173 预览；按本人要求留在 `agent-os`，不新建分支。
- [ ] 1097×826 深色自动化浏览器显示空白，隔离导入真实组件报动态模块加载失败，视觉验证未完成；未修改无关启动代码或绕过登录。
- [ ] Linux 工作区无法刷新及实测 macOS BetterMe.app。

## v0 最新代码启动 · 2026-11-14

- [x] 获取远端 `agent-os`，确认最新基线 `95256e2`；非交互锁定依赖同步、前置五包构建成功。
- [x] 独立分支仅新增精确预览 Host 白名单；5173 启动、Host 请求 200、独立浏览器登录页及无 JS 错误验证通过。旧浏览器会话重载空白，未伪称旧会话恢复或登录后功能通过。
- [x] 双端构建 9/9、桌面测试 22/22 通过；未修改业务逻辑、调用模型或恢复旧自动任务。
- [ ] macOS BetterMe.app 刷新/实机验证不适用于当前 Linux 工作区，未执行。

## PDF 翻译发布切片 · 2026-11-14

- [x] 整理三页合成 PDF 的本地/显式云通道、必要资料入口、术语/公式分开审阅和 Web/Electron 验证；未包含真实资料、密钥或私有测试产物。
- [ ] 真实 DeepSeek 同样本质量对照仍需本项单独授权；发布不等于该门已通过。

## PDF 云端强模型选项 · 2026-11-14

- [x] 默认本机；按作业显式授权官方 DeepSeek，原件/术语/模型绑定、请求上限、只读恢复、公式与术语分开审阅。9 次合成回放通过真实排版，保留已知公式质量失败；未改正式服务及全局聊天模型。
- [x] 安装资源双端分别验证临时密钥/已配官方密钥；创建成功回执丢失，重开只读找回，新增执行 POST 为 0；相关 23/23、桌面 23/23。记录见下方报告。
- [ ] 同三页/六术语的真实 DeepSeek Pro 对照仍未授权；0 真实云端翻译请求。证据与复验方法见 `docs/reports/learning-translation-cloud-2026-11-14.md`。

## 履历选材到原句、听写核对 · 2026-11-14

- [x] 明确选一段已确认经历的当前可见原句，定位伴写；独立材料不挂靠、不继承发送同意、不因跳转而调用模型。本轮只做选句和引用，不切换已有云端写作流程。
- [x] 可点击原词核对否定、数值、术语和严格对齐的低置信词；五句固定合成输入（否定 3/3、数值 4/4、术语 1/3）揭示“重试/Redis”未保留。合成结果、导出验收、命令与回退见 `docs/reports/career-inventory-review-handoff-2026-11-14.md`。
- [x] 此片最终安装资源网页含听写、桌面文字链路均通过；全量普通 4,935 通过/20 跳过、质量 64/64、定向 50/50、桌面 23/23，类型、lint、构建及同步通过。与其他并行线未验门分别记账。
- [x] 14:37 自然解锁后的最终安装版听写已补验：项目 Electron 45.2.3 及安装包自带 Electron 34.2.0（隔离副本的 112 个运行时条目逐一核对）均退出 0，626 个安装资源 hash 前后未变。空格/鼠标、未按住拒绝、松手/退出停轨、核对/丢弃/只追加不自动保存和导出均通过；0 真实麦克风与云模型调用。前次锁屏拒绝保留为负例。

## 云端五例与分步文本写作 · 2026-11-14

- [x] 本人新授权后复用当前DeepSeek配置，在独立benchmark身份经正常Host/tasks/resolver实际5次调用：4冻结、1来源句柄契约失败、0未决、无重跑；同v7/完整hash/根上限只读重算两批，完整质量不可比，不指定最佳模型。
- [x] 同一内核新增选材/追问→精确计划本人确认→显式成稿→逐条批准/独立版本→Markdown导出；未发送回答私有恢复但确认/发送同意不恢复，丢创建与异步指纹仍用原编号；迟到结果私有留存不采用。跨字段回答、未知数字、未负责上线、超长确认与回执负例先红后绿。
- [x] 最终完整pnpm test退出0：普通4,950项/4,930通过/20原条件跳过，独立64/64；关联63/63、桌面模块23/23、类型16/16、lint零warning、双端构建9/9。626资源同hash同步与同内容备份、原模型/个人数据不变及服务清理见唯一报告 `docs/reports/resume-cloud-text-loop-2026-11-14.md`；未提交推送。
- [ ] Web此前实际观察到2次显式调用与独立版本1，下载字节/完成态重开未核对。最新截图已证实5341浏览/下载均始终允许，但一次原地址工具重试仍拒；属于显示规则/工具判定不一致，下一步本人安全重连，不再改权限或索要相同截图。原任务仍revision10/模型2/工具0/同一回执、80文件hash未变，此次0新增执行且未启动服务/窗口；最小诊断已留本机未外发。工具恢复后再补双端下载、新进程重开及Host重启；新两阶段真实云端质量与完整语义源审仍未完成，不能以构建或接口替代实测。

## 旧稿倒序盘点与私有工作画像 · 2026-11-14

- [x] 导入后分流、随时开启/恢复、按材料倒序访谈、作品与未解析原文单列、分用途授权、逐项确认、同主题替换/撤回、材料排序与精修引用。JD 只比对本人选定的原词，不调整分数或推断文化。
- [x] 使用临时账号、合成旧稿和模拟推理验收真实 Web/Electron：刷新无盘点 POST/无额外推理、不同意的回答未进入策略；两端实际导出与公开投影不泄露新偏好。定向6/6、桌面22/22、类型16/16、构建9/9和完整回归结果、资源与回退见 `docs/reports/career-inventory-2026-11-14.md`。
- [x] 同日续片增加本机普通话按住输入与纠错，不存音频，不自动保存/发模型。真实 WASM 配合合成音轨、桌面权限、回归和资源回退见 `docs/reports/career-inventory-dictation-2026-11-14.md`。
- [ ] 真实强模型同样本同预算质量比较、真实麦克风/口音与持续语音主持未验；未提交/推送或重启正式服务。

## PDF 真实本机转换与恢复 · 2026-11-14

- [x] 独立Python3.12.14/PDF2zh-next2.10.2/BabelDOC0.7.1及182份固定hash公开资源实际准备完成，不覆盖系统Python/个人缓存、不下载LLM权重。源码与资源许可分开、运行时不打入发行包；macOS ARM64结论不外推Windows。
- [x] 原创三页PDF实际五个作业：0次推理前失败、9次产出拒绝、9次取消、9次结构守卫候选拒绝、9次六术语候选拒绝，累计36次真实本机请求。最终9页逐页渲染/全文核对，公式名词误译未过门，零候选获接受，无云端/收费调用。
- [x] 实装定位并修正真实资源上限、expanduser私有路径、可回写资源副本、macOS系统代理、finish不退出及公式占位输出结构问题，红→绿留证；不把结构守卫或重排成功当语义正确。取消保留9次用量，清理自有进程后零原生临时作业目录。
- [x] 实际Electron/built preload三组“新进程→重开→Host重启”，恢复成长POST均0、9→9/18→18/18→18；最终拒绝审阅也恢复一致。最终Web刷新18→18、adapter2→2、同意false且静音，未用可见画面替代调用计数。
- [x] 最后完整pnpm test实际退出0：普通4,925项/4,905通过/20原有跳过、独立62/62；定向13/13、类型16/16、双端9/9、桌面22/22、lint零warning、真实离线引擎探针与资源5/5。616资源同hash可回退同步，actual installed main/preload/React离线两窗口已验。专用窗口/5338已关闭，个人SSOT/Gold无diff，并行改动保留，未提交推送。
- [ ] 正式入口未配置；英文公式/通用翻译质量、Windows原生隔离、OXR、DeepTutor服务、STT和真实隔周掌握仍未放行。最新用户转为附件方案扩展，仅分析；云端对照须另明账号/接收方/资料/预算，不能从附件推定外发授权。唯一真实续片：`docs/reports/learning-translation-real-2026-11-14.md`；下方模拟阶段作为历史保留。

## PDF 中译英作业协议试点 · 2026-11-14

- [x] 同一 Host/owner 私有学习库增加冻结来源/模型digest/术语表的后台作业，先记账再派送，32次/10分钟、取消/中断/撤权、候选字节校验、六项本人审阅、模拟件不能接受。单次勾选提交即消耗；丢回执只读核对不复用许可。
- [x] 真实Web丢创建响应，刷新/原编号GET不重发；实际Electron新进程/再次打开/Host重启后恢复三个区间执行POST均0、静音、用量不增。主动停止保留1次已发生计量，无候选；跨窗口撤权约1.8秒停转换/清正文。
- [x] 三页原件/候选画布与文本分看，模拟草稿下载/拒绝审阅/回执冻结、错误术语零派送；默认未配置真实界面禁用，0成长写入。390px浅深色单列、44px控件和可见Tab焦点目视核对。
- [x] 固定版本本机adapter实验接口，未装引擎/下载资源或调用真实模型；原生协议替身2/2验证能力代理、环境不继承、并发拒绝与POSIX进程组清理。修复拒绝请求错误释放他人占位，红→绿日志保留；Windows原生隔离未验时明确不启动。
- [x] 最终完整pnpm test退出0：普通4,921项/4,901通过/20原有跳过，独立62/62；类型16/16、双端9/9、桌面22/22、runtime10/10、lint零warning。地图旧单行正则改AST连接断言，保留缺依赖/错调用负例，不改并行页面代码。
- [x] 616桌面资源可回退同步，实际安装main/preload/React隔离离线两窗口通过。个人三份SSOT与Gold无diff，职业写入/真实模型0；并行壁纸/设置/Autopilot等保留，未提交推送。唯一报告：`docs/reports/learning-translation-pilot-2026-11-14.md`。
- [x] 此后已实际安装固定引擎/离线资源并记录真实中译英质量、耗时/失败与恢复，见上方真实续片；质量拒绝不标完成可用译文。AGPL实际部署/分发评估、Windows原生清理、OXR/DeepTutor服务仍未放行。

## 外部资料与隔时复测 · 2026-11-14

- [x] 附件近期两轮落地：owner 隔离原件字节/不可变版本、逐页引用/坐标/哈希、PDF 原页高亮、选段与题目本机点播、可恢复原答/代码、提示前原答、到期换题、计划差异/拒绝/采纳和五项本人项目验收。原合成入口不迁移、不覆盖，共用原内核实现，不读取职业任务或改个人事实。
- [x] 真正原创中文 PDF 第2页 → 显式练习 → lookup断点 → 关Web/重启隔离Host/全新Electron → 同owner/原答/引用/断点 → 第二个Electron进程静音恢复 → 明确继续；两个恢复区间成长POST均0，同次lookup=1。Web与桌面原生选段/题目发声状态、停止、朗读中退出后不续播均观察通过，不当作Windows声学试听。
- [x] 受控隔周 4/4→故意新失败2/4→拒绝不改计划→采纳补练→第三道不同操作编号4/4→本人项目完整导出；三次记录与提示/验证器v1-v3、全部复盘不覆盖，累计lookup3/工具18/模型0。一次补练采纳严格绑定对应证据，不反复沿用旧许可；原根预算耗尽不借新尝试补额。
- [x] 同名修订保留旧引用；混合扫描逐页“需要识别”、双栏“需校对”、损坏拒绝；撤权可取消且跨窗口约3.4秒停音、清原页/正文、计量不归零。客户端异步文件切账号在POST前拒绝；真实认证跨owner元数据/字节/选段/路径均404，职业写入0。
- [x] PDF改嵌入固定许可的Noto子集，附OFL/hash/生成器；PDF.js与Poppler交叉目视三页和混合/双栏，两次生成四哈希一致。浅深色、默认原生窗口、390px扫描/撤权/展开代码与行为JSON目视；成长按钮44px、键盘焦点、无页面横向溢出。合成预置布局与实际按钮演示分账。
- [x] 最后依赖冻结后完整 `pnpm test` 实际退出0：普通4,910项/4,890通过/0失败或取消/20原有跳过，独立62/62；类型16/16、lint零warning、双端9/9、桌面22/22、runtime10/10。普通Node先红检出桌面runtime缺直接PDF依赖，离线补同版依赖后转绿。最终全量日志与原始回执归本片唯一报告，不相加套件重复计数。
- [x] 587安装资源同清单可回退同步，实际安装main/preload/React隔离离线两窗口通过；专用验收窗口和5336已关闭，原正式进程/profile保持。备份与原始账单见 `docs/reports/learning-materials-retest-2026-11-14.md`。当前未提交/推送，仍agent-os；原R1–R8不恢复，真实简历/求职/FactBase/模型配置不改。
- [ ] 此阶段之后PDF作业协议及真实运行见上方新记录，真实译文已验但拒绝；OXR扫描页、DeepTutor服务、Windows实机声音、语音输入/云端音色、语义评分与实际隔周保持也不冒称通过。

## 本机朗读与 Windows CI 排查 · 2026-11-13

- [x] 伴侣/岗位工作区回复共用本机点播与停止，只接受成功完整正文、本机语言音色；退出/隐藏/切换停止，恢复不重播，未发草稿沿原恢复机制保留。不引入语音凭据、收费调用或麦克风。
- [x] 四种模拟供应商 × 两入口 × Web/Electron 共 16 组原生启停，以及中英句段、快速切换、键盘、卸载重开和独立进程恢复通过；深浅色/390px 粗指针布局目视及 44px 点击高度通过。0 外部模型/个人资料变更，已关闭自己新建的验收窗口和服务，原服务不动。
- [x] 实查基线 Actions `43387764396` 的 Windows 普通 33 失败和桌面 4 失败；修正 Git 规范根比较及路径/SQLite 清理/平台拒绝/预算时序测试，不取消沙箱或 ACL。关联 Host 91 通过/1 opt-in 跳过，本机桌面 21/21。
- [x] 完整回归单独复现旧响应取消的未处理异常，新增先红回归后仅处理 best-effort 清理拒绝；身份拒绝仍生效。身份/HTTP/朗读/伴侣相关 35/35。
- [x] 最终普通全仓4,876通过/0失败/20条件跳过，独立评测58/58；类型16/16、零warning lint、桌面构建9/9、桌面21/21、Memory检查与diff检查通过。相邻App536资源可回退同步，清单/备份统一见 `docs/reports/local-speech-windows-ci-2026-11-13.md`。
- [x] 本人授权后限定28文件正常提交推送 `c3e4fb2`，本地/远端一致、无新分支/强推；提交前关联38/38和桌面21/21通过。新 Actions `43427883983` 的 Windows 桌面作业131893717291已最终成功，含成品启动及自有服务清理。
- [x] 首轮Windows普通4,880通过/3失败/20条件跳过；新增失败是HTTP协议夹具的60秒预算、10ms响应猜测、200次归档等待。两个受控场景本机先红后绿，夹具同步修正后关联26/26通过；仅CI总上限20→30分钟，不改生产预算或安全规则。
- [x] 第二轮修正正常推送 `c67f5d1`，Actions `43431952687` 的Windows桌面及其他平台通过；前轮3项HTTP已过。Windows普通仍4,871通过/2失败/20跳过：40ms生成夹具在预检先耗尽，以及代理文件native进程退出3221226505，原始回执保留。
- [x] 40ms夹具加慢预检在本机两次先红，再按实际生成barrier推进39+1ms，保留abort/原额/1次计量/重开断言。Windows原生退出对照官方Node问题，只调整Windows CI为24.16.0并增5次实际代理回归，完整门不减。
- [x] 第三轮已正常推送 `897f423`，Actions `43435709198` 的Windows5轮代理文件与桌面成品启动最终通过；普通4,880通过/3失败/20跳过，前轮HTTP与40ms生成已过。40ms生成用例本机连续10轮通过，不当作10个不同测试。
- [x] 本机全仓4,875通过/1个UI短轮询失败/20跳过后，150ms实际采用回执先红复现，UI helper改为5秒有界条件等待，8/8通过；双端构建9/9、桌面21/21及536资源同hash可回退同步。
- [x] UI夹具修正后的本机完整重跑退出0：4,876通过/0失败/20条件跳过，随后独立58/58；前次失败原始回执保留，未拼接定向结果冒充完整绿灯。
- [x] 第三轮新失败逐项可复现后修正：字幕等待真实identity就绪、批注按稳定ID覆盖早/晚1ms、Vite夹具根经realpath。原生fs-event崩溃另核对上游精确修复，仅Windows CI Node固定24.21.0；不冒称macOS复现Windows C崩溃。4个Web文件57/57、类型16/16、lint零warning、双端构建9/9、桌面21/21、536资源可回退同hash同步。
- [x] 这批修正后的本机完整 `pnpm test` 实际退出0：普通4,897项，4,877通过/0失败或取消/20原有条件跳过，随后独立58/58。新增1项为另一种批注排序；个人三份SSOT相对本片基线无差异，未触碰真实简历或求职数据。
- [x] 第四轮正常推送 `374aa45`，Actions `43440809655` 的Windows前置门/桌面成品及其他平台最终成功；普通4,883通过/1失败/20跳过，第三轮3项全过。唯一剩余大文本迟到归档先用受控外部读取守卫约4秒复现，再改测试等待生产GET串行发布新修订/artifact后核对完整原文，2/2通过；30秒/3秒迟到/暂停不采用/原计量等保留。原Windows无errno，不伪称已定位具体syscall；无生产实现/权限修改。
- [x] 第五轮补丁关联HTTP/身份26/26、类型16/16、lint零warning、双端构建9/9、桌面21/21通过，536资源同hash可回退同步；完整 `pnpm test` 再次退出0，普通4,877通过/0失败或取消/20原有条件跳过，随后独立58/58。最终Windows仍只认最后SHA的实际Actions，未碰个人三份SSOT或简历/求职数据。
- [x] 第五轮 `a59be31` / Actions `43446485326` 的Windows普通实际4,904项，4,884通过/0失败或取消/20原有跳过，迟到归档和前置门全过；桌面成品亦最终成功。随后独立58项29通过/29失败，同源于Gold原生反斜杠清单key，不是29个新模型质量失败。
- [x] Gold实际递归遍历注入两种路径适配器，Windows约1ms先红后改为逻辑POSIX key/物理原生访问；完整Gold15/15含新增两平台、原hash/许可/标签隔离/篡改/额外文件/链接拒绝均过。该文件加入Windows早期门，冻结v1/旧分数/hash及个人SSOT不改，完整门保留。
- [x] 第六轮补丁完整本机重跑退出0：普通4,877通过/0失败或取消/20原有跳过，独立60/60（新增2条路径回归，旧58条不删）；类型16/16、lint零warning、双端构建9/9、桌面21/21、协议与runtime10/10、Memory/diff/YAML均通过。仅6个评测/CI/交接文件，未再替换安装资源或触碰个人数据。
- [x] 第六轮 `476e59d` / Actions `43452149622` 的Windows普通4,904项再次4,884通过/0失败或取消/20原有跳过，Gold前置门及桌面成品最终成功；独立60项59通过/1失败，报告清单的原生反斜杠使3份PDF前缀计数成0，不是Gold旧29项失败。
- [x] 报告真实遍历的Windows路径适配器约2ms复现同一0≠3后，逻辑key统一POSIX、物理访问仍原生；批次比较复用同一遍历并核对规范key。两平台路径与Gold17/17、实际HTTP到三份PDF文件头/完整字节/hash核验通过；链接/非普通文件拒绝、全计划失败分母、0额外推理和完整门均保留，个人SSOT/旧评测数据不改。
- [x] 第七轮补丁本机完整重跑退出0：普通4,897项，4,877通过/0失败或取消/20原有跳过，独立62/62（新增2条报告路径回归）；类型16/16、lint零warning、双端构建9/9、桌面21/21、协议、runtime10/10、Memory/diff/YAML均通过。限定9个评测/CI/交接文件，安装资源及个人数据不改。
- [x] 第七轮正常推送 `d5ca112`，Actions `43457619995` 的Windows桌面成品5分20秒通过、其他平台也成功（macOS DMG busy未再现）；普通4,883通过/1个反馈UI竞争失败/20原有跳过，独立62项因前段失败未执行。Gold/报告路径前置门成功，不冒称完整评测已过。
- [x] 正常反馈表单在真实identity请求增加60ms延迟后，本机同一2秒/busy=none失败先红；全部五条正向流程共享快照就绪与解除禁用barrier，完整UI10/10通过。两秒上限、原授权/内容hash/采用回退/导出/0自动重跑等断言保留；未改生产实现或权限。
- [x] 第八轮补丁本机完整重跑退出0：普通4,877通过/0失败或取消/20原有跳过，独立62/62；类型16/16、lint零warning、双端构建9/9、桌面21/21、协议/runtime10/10、Memory/diff/YAML均通过。536资源同hash可回退同步至报告最新备份，仅一个合成Web测试及三份交接，个人数据/原服务不动。
- [x] 第八轮正常推送 `f65b31e`，Actions `43462234239` 的Windows桌面5分10秒及其他平台成功；普通4,883通过/1个采集器非法输出用例失败/20原有跳过，前轮UI已过。独立62项因前段失败未运行，未拿前置/本机绿灯替代。
- [x] 真实Git捕获加3.1秒慢准备先红复现0≠1；仅正向合成policy从3秒设30秒，保留慢准备并要求实际处理一次输出/非超时，新增有效JSON模拟泄密实际拒绝和200ms准备超时0模型/保留尝试/不重试。完整采集器15/15过，加入早期门；原CI无错误码，不假装已捕获，新断言附实际码供区分。生产时限/权限不改，新增1条独立测试不是跳过旧断言。
- [x] 第九轮补丁本机完整重跑退出0：普通4,898项，4,878通过/0失败或取消/20原有跳过，独立62/62；类型16/16、lint零warning、双端构建9/9、桌面21/21、协议/runtime10/10与Memory/diff/YAML均通过。仅Host合成测试/CI/交接5文件，Web/安装资源及个人数据不改。
- [x] 最后正常提交 `3a31cf2`，本次实查本地/远端同SHA，Actions `43467648072` 的Windows普通132030936909及桌面132030938146均已最终success，前轮CI阶段结束。仅覆盖该旧SHA；2026-11-14新学习功能尚未发布，不能继承旧绿灯。实际Windows系统音色始终与CI打包分开验收。

## 第一条合成成长闭环 · 2026-11-13

- [x] 最新明确授权范围已完成：现有 Agent → 成长闭环串起目标、合成资料、原代码/原答、真实受限 lookup、持久断点、明确继续固定验证、本人验收及完整 JSON 导出。共用 `AgentTaskKernel` 实现，独立 owner 合成目录，不读取职业任务或写简历/FactBase。
- [x] 重开 GET-only；稳定命令 ID/版本对账，未知不重派；失败修正仍计原根，额度耗尽可读停止，不以新根加额。原请求/断点/报告/项目完整绑定，guest 异常不能冒充权限拒绝，代码/派送前最后一跳撤权有回归。
- [x] Host 全目录 736 项：726 通过/10 条件跳过/0 失败；相关 Web 68/68、Desktop 21/21、全仓类型16/16、零 warning lint、双端构建9/9通过。Browser 重载不增 POST，两个独立 Electron 进程及中间 Host 重启保留 lookup=1；最新536安装资源差异0、成品离线两窗口通过。
- 范围/日志/视觉/回退唯一权威：`docs/reports/personal-growth-first-loop-2026-11-13.md`。0 外部模型/真实资料变更；原正式窗口和服务未由本轮重启。实施验收时未提交推送，随后本人已明确要求将本片沿现有 `agent-os` 发布；最终远端和 CI 以 Git/Actions 回执为准。4/4不作语义评分或独立掌握认证，仍 `pending_retest`；四类外部引擎和此前暂停 R1–R8 不据此算完成或自动续跑。

## Studio 懒加载 504 与白屏恢复 · 2026-11-13
- [x] 实际隔离 Chrome 复现同一 `CareerStudioWorkspace.tsx?t=1794532225701` 动态导入失败，日志定位 `qrcode.js?v=fc225f4f` 连续 504；原服务存活和首页200不足以覆盖懒加载。qrcode 包存在，旧预构建索引缺项；运行依赖同步后须验证模块图或重启开发服务，不能只看存活。
- [x] 仅备份 `.vite` 生成缓存至 `/private/tmp/betterme-vite-recovery.N5vQcx/previous-vite-cache`，正常关闭 Web 后由 `dev-server.mjs --force` 恢复。托管岗位服务沿原目录恢复；Host/OIDC/Ollama 未重启，所有健康200。同 URL 导入转绿，合成组件标题/授权初始区可见、未自动授权、当前资源504为零，截图 `output/playwright/studio-cache-recovered.png` 已目视。
- [x] 本轮为运行缓存修复，没有生产组件修改或适合锁定环境缓存的纯单测 seam；保留实际浏览器红→绿证据，不伪造代码回归。合成渲染断言曾误等未授权前不可见的抗压tab，改验授权初始区后通过；没有为验收建立权限范围。真实白屏窗口需刷新一次，保留账号/数据库/浏览器状态。修复阶段只更新本地记录；本人随后明确要求推送，本次仅提交两份交接记录，缓存/日志/截图仍留本机。

## 相关服务可用性复核 · 2026-11-13
- [x] 本人要求启动相关服务；实查 Web 5173、Agent Host 5179、岗位服务 5178、现有 OIDC 18000 与 Ollama 11434 均已运行。页面/入口模块、Host 与岗位带授权健康检查、Web→Host 同源链路、OIDC discovery 和 Ollama version 均通过。
- [x] 复用原进程，保留账号、数据库、凭据和用户窗口；未重启、调用模型或重启自动目标。执行 `pnpm memory:check` 时 pnpm 自动按新锁同步依赖（缓存复用 167，+167/-88，无下载），检查通过；不声称旧后台已加载本轮新源码。只追加本地状态记录，未提交推送。

## 工作区分组发布与 README · 2026-11-13
- [x] 沿原 `agent-os` 将工作区按共享协议、统一内核、沙箱、Studio、桌面、两组 Web、评测与文档分组提交；隔离 detached 工作树整合远端十个提交，保留发行包安全/持久化后台和菜单栏，没有新建分支或强推。
- [x] README 增补六组详细功能、报告链接及待验边界；归档原本地/远端当前上下文。全仓类型 16/16、零 warning lint、Desktop 21/21、完整桌面构建 9/9 通过；整仓最终结果与发布状态以发布回执为准。
- [x] 相邻 App 534 资源可回退同步，与构建逐路径/字节比对零差异；Electron 45 构建及 Electron 34 安装成品隔离离线两窗口均通过，0 真实模型调用。原服务、账号/凭据/资料和历史 stash 保留；新后台由本人正常重启加载。
- [x] 独立简历评测组 58/58、账号隔离复验 3/3、两个浏览器文件复验 6/6、修正后的旧断言 14/14 通过；普通整仓阶段仍实际 4,817 通过/1 失败/2 超时取消/20 跳过，不拼接定向结果声称整仓全绿。失败、复验和负载/期限取舍均保留回执。
- 不恢复此前暂停的 R1–R8 自动目标、不更新 Release、不默认采用个人候选。原始失败、测试计时取舍、提交和回退目录统一看 `docs/reports/agent-os-workspace-publish-2026-11-13.md`。

## 历史归档索引

- 2026-11-11 及更早阶段进度与待办详情已无损归档至 `archive/progress-history-20261111.md`（更早期记录在 `archive/progress-history-20261107.md`）。

## 岗位采集、持续探索与桌面同步 · 2026-11-25

- [x] Workday 关闭证据贯穿详情、探索与后台收件箱。来源作用域去重，保留旧收件箱身份与观察历史。
- [x] 受控重试、Retry-After、后台检查点、JSON-LD 跨次续采，支持暂停、继续和变动边界。
- [x] 公司、搜索词、城市、区县与来源共享搜索计划，收件箱保存后带已保存 JD 快照进入匹配，时间提示使用实际时钟。
- [x] 全国／城市／区县以及中英出差证据按原文约束，平台批量模式保留精确同义词，用户能从运行时状态区分当前能力。
- [x] 合成贯穿、历史 SQLite、Chrome 回放、类型、Lint、双端构建和 arm64 成品检查。保留旧本机应用备份。
- [ ] 现场核对四家国内平台账号授权后的可见正文与覆盖，补智联批量搜索的可复测来源证据。详见 docs/reports/betterme-job-collection-2026-11-25.md。

## 本轮采集回执与办公地址落图 · 2026-11-26

- [x] 本轮已入库岗位作为主列表。原站卡片保留独立展开入口，实时流缺失回执纳入部分完成，登录恢复按桌面和网页能力提示。
- [x] 地址入口复用本轮索引快照和地图筛选，查询全范围中未上图岗位并选取一批 50 个以内。地址或候选需经本人确认后更新办公点。
- [x] HTTP 与临时 SQLite 验证同发布相同摘要保留来源街址和已确认办公点，明确地点冲突撤销旧点，历史版本通过同发布证据兼容。
- [x] 隔离浏览器验收 4 张卡中 2 岗入库、确认前 0 点、确认后 1 点。Atlas 工作区分组 95/95、回执与恢复专项 49/49、岗位服务专项 79/79、桌面测试 31/31。
- [x] 全仓类型、Lint、全仓构建、桌面构建、macOS arm64 成品隔离启动与资源比对通过。旧成品备份 `output/.app-backups/atlas-collection-map.fx399pzj/BetterMe.app`。
- [x] 分别推送办公地址保留、未完整实时回执、Atlas 地址核对三个提交。隔离检出复验 61 项、浏览器贯穿、Lint 和桌面构建通过，远端分支指向 `0e8e3df`。
- [x] 修复 Windows 的 Atlas 旧断言、简历质量等待和 Studio 合成测试预算争用，保留生产预算。提交 `b45d195`、`8c12017`、`68aff38`。CI 45737247858 的 12 项作业及 Pages 45739294857 均通过。线上版本确认包含上述三批，真实脚本和样式响应成功。
- [ ] 真实招聘账号、真实完整 JD 覆盖率和在线地图服务仍需在应用内分别验收。

## 零编造守卫中文数词与评审输入完整性 · 2026-11-26

- [x] `hasUncitedWritingNumber` 识别中文数词（三成、五人、两倍、十余万、百分之三十、翻番、一半、百万级、第一名、一万五千），与阿拉伯写法共用同一键（三成 ≡ 30%、五人 ≡ 5人、名/位 ≡ 人）；约数（余/多/+）单独成键。冠词式“一个/一名/一次”和“二次开发”不计数。新增 `packages/core/tests/writing-grounding.test.mjs` 6 项。
- [x] Rubric judge 不再截断到 6000 字：单字段超过 48,000 字时标记 `judgeSkipped`（`judge_input_exceeds_window`），不评分。每次评分记录 `selfPreferenceRisk`（同模型家族 / 不同家族 / 未知）。新增 `apps/agent-host/tests/eval-rubric-judge.test.ts` 3 项。
- [x] 类型检查（contracts/core/agent-host/web）、相关 ESLint、domain-evals 13/13、resume-quality 98/98 均通过。全量单测 18 项失败，撤回本次改动后完全相同，属于工作区内其他未提交改动。
- [ ] 后续：评审改为按任务定制的带权重检查清单；守卫之后增加语义蕴含检查（MiniCheck 类本地模型）。依据见对标报告。

## 本地语义核查（零编造第二道闸）· 2026-11-26

- [x] 新增 `apps/agent-host/src/verification/semantic-verifier.ts`：本地 Ollama 判断改写句能否从本人原文推出，返回结构化 JSON 或 MiniCheck 的 Yes/No。模型名与摘要都锁定，摘要可显式配置，否则首次使用时固定；验证器自身的输出也要校验，不直接采信：问题片段必须是改写句的原文子串，“矛盾”必须逐字引用原文，否则降级为“推不出”。
- [x] 新增 `kernel/semantic-review.ts` 并接入 `kernel/service.ts` 的两条草稿路径。逐句核查每次计一次任务工具额度。有原文引证的矛盾会退回模型修复；推不出的保留但标记 `flaggedPatchIds`。验证器未配置、模型缺失、额度或时间不足时，相应句子标为 unchecked，不静默放行。回执记录 `acknowledgedSemanticPatchIds`。
- [x] Web `CareerTaskPanel`/`App`：被标记的条目必须逐条勾选“我已核对”才能批准，保存前再校验一次。评测新增可选门禁（`eval:run --semantic`）：矛盾为硬门禁，推不出扣领域分，未运行的写进失败摘要。
- [x] 默认只在生产入口 `cli.ts`（`careerSemanticVerifier: "environment"`）启用；`BETTERME_SEMANTIC_VERIFIER=off|instruct|minicheck`，另有 `_MODEL/_DIGEST/_ENDPOINT`（仅限回环地址）。测试与嵌入式 Host 不会隐式连接本地守护进程。
- [ ] **冲突待处理**：另一位 Agent 在 20:08 前后把 `kernel/service.ts` 拆成 `career-tailor-executor.ts` 等文件（尚未完成，`server.ts` 暂时无法通过类型检查）。语义核查目前只接在 `service.ts` 里，拆分完成后需要迁移到 `career-tailor-executor.ts` 的草稿路径。
- [ ] 尚未执行 `pnpm desktop:build`，也没有用真实 gemma4 做效果评测。

## 本地语义核查收尾与实测校准 · 2026-11-26

- [x] 修复 `apps/agent-host/src/evals/graders/semantic-gate.ts` 对 `EvalBenchmarkCase` 联合类型的收窄，`agent-contracts / core / agent-host / desktop` 及 `web` 相关文件零类型错误、ESLint 零警告。
- [x] 确认 `kernel/service.ts` 拆分到 `kernel/career-tailor-executor.ts` 后，两条草稿路径与 `semanticVerifier` 已完整接入；同步补齐桌面运行入口 `apps/desktop/src/runtime/server.ts`（非 smoke 模式）与容器入口 `apps/web/server/runtime-server.ts` 的 `careerSemanticVerifier: "environment"`，以及客户端错误文案与英文提示。
- [x] 补全测试：新增 `apps/web/tests/career-task-panel.test.tsx` 2 项语义审阅与回执恢复 UI 测试、`apps/agent-host/tests/semantic-review.test.ts` 的 `draft_from_anchor` 与 `text_v1` 跳过冗余调用测试；目标 13 个测试文件 89/89、桌面测试 34/34、简历质量测试 98/98 全通过。
- [x] 实测本机 `gemma4:e2b-it-qat`（摘要锁定 `07ea59a4...`）：初版对中文无数字架构词（如“基于云原生微服务架构”“分布式链路追踪”）漏检 1 项；调整 `instructPrompt`（显式声明通用维护/排查不隐含未提及的架构与技术词，并保持 `verdict` 在 `issues` 之前的输出顺序以避免小模型输出空 `issues` 或把支持句误写成 issue）后，16/16 实测全通过（6 正例零误报、6 技能/职责/成果/头衔编造全拦截、3 显式矛盾全带原文引证、1 提示词注入抵御；中位 1.12s，p95 1.87s）；`pnpm eval:run --target replay:pass --suite experience_refine --semantic --no-save` 6/6 通过（100.0 分）。
- [x] `pnpm desktop:build` 11/11 构建通过、`pnpm eval:meta --no-save` 33/33（68/68 反例全拦截）通过。
- [ ] 待并行工作区改造稳定后，再执行 `pnpm desktop:dist -- --dir` 并同步打包版 `../BetterMe.app`。

## 2026-12-09 运行时压力测试与第二轮优化

- [x] 同一回环 Agent Host 下运行两版并发和故障负载。640 ms 桥的热状态 P95 为 647.6 → 2.1 ms。保留明确的扫描结果与受理时长，对权限撤销和取消后的指令计数做断言。
- [x] 镜像连续横竖屏、侧栏拖动、菜单和 HUD 更新、长历史与结构化流完成真实组件压测。1,000 条历史下逐秒记录 120 秒，校验全部正文、终态、历史可达和阅读锚点。
- [x] 全仓类型检查 18/18、ESLint、性能预算 15/15、桌面测试 51/51；macOS arm64 完成打包、启动验证和本地应用同步，462 个角色资源核对一致。
- [ ] 真实手机扫描耗时、原始会话未归因的位移、较慢 CPU 下窗口还原和超长回复堆峰值仍需真实负载验证。原始日志见 `output/perf-bench/runtime-stress-20261209/`。
