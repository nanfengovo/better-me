# Active Context

## 当前焦点

**2026-12-14 法医级简历交叉取证 Agent 升级、全链路深度性能优化与精细化 UI 工艺打磨（双端同步）**　完成两项核心工程专项并同步至 `../BetterMe.app`：（1）**法医级简历诊断与源码交叉取证 Agent**：将 PDF 文字层物理预检（`vector_outlined` 矢量轮廓 0 字符隐患、`scanned_image`、`clickableLinkCount === 0`）持久化进 `FactBase.importSource.pdfAtsPreflight` 并在 0 Token 初诊卡置顶 P0 告警（即使 OCR 已挽救正文）；升级只读脱敏 `LocalRepoHarvester v2`（深度 3 项目发现、排除构建/声明文件的 `languageBreakdown`、`gitActivity` 最新提交与脏工作树检测、`testEvidence` 用例数与仿真环境 `P95` 基准标注、8 类高价值工业/软件工程机制特征识别，严禁读取密钥与源码字面量）；新增确定性双语与学信网学历口径核查（`Junior College` vs `Associate Degree`、专业名截断、中英百分比冲突）及跨仓库三角印证引擎 `resume-forensic-audit.ts`（识别高价值遗漏项目、技术栈/时间线漂移、被低估核心机制与三套主投赛道排序）；在 `resume_refactor_plan` 接入受 `harvestedProjects` 显式勾选授权门控的 `newAddition`（`new_project / new_claim`），并在 `ResumeRefactorCanvas` 提供异步分块的「四件套闭环交付包」导出（诊断与改写报告 `.md`、源码证据与面试防守手册 `.md`、自带数字文字层与可点击链接自检的中/英一页 A4 可编辑 `.html`）。（2）**全链路深度性能优化与 UI/动效质感升级**：落地增量 $O(1)$ 上下文预算估算器 `fast-composer-budget.ts`（1000 轮历史 40 次按键预算计算从 `330.44 ms` 降至 `0.10 ms`，提速 `3,304×`，且经单测证明与 `compileLocalChatContext` 100% 逐字段等价）、`useWorkspaceRecovery` 字段级增量 Zod 校验与 `WeakMap` JSON 片段缓存（保留同步 CAS 多窗口冲突拦截）、`AgentCompanion` 线程与消息项级 `React.memo` 隔离（500 条历史消息真实 DOM 输入延迟 P50 从 `18.739 ms` 降至 `6.660 ms`）、`AgentMarkdownRenderer` 代码围栏感知空行前缀流式缓存（120 次流式增量解析 P50 从 `0.602 ms` 降至 `0.407 ms`）、桌面悬浮伴侣双端 IPC 语义快照去重（200 拍冗余 IPC 从 `202` 次降至 `21` 次，`-89.6%`）及 `DynamicIsland` 后台隐藏态秒表休眠；全面清除残留 `transition: all` 与 `scale(0)` 入场，补充长历史 `content-visibility: auto`，并在 2× Retina 亮/暗双主题实机巡检中顺手根因修复 `ClaimKindSelector` 跨卡片层叠遮挡（Portal 化）、右侧 Agent 栏展开时顶栏 `简历工作室` 菜单碰撞及 `我的简历` 选择器压缩截断。全仓 `typecheck`、ESLint（`--max-warnings 0`）、`pnpm perf:guard`（0 违规 / 1,846 文件）、15/15 性能门禁、新增法医/运行时回归单测及 `../BetterMe.app` 打包签名与安装态隔离冒烟全部通过。**卡点**　无（无正式证书重打包导致 macOS 签名身份变化，真机镜像权限按需复核）。**下一步**　在真实工业软件/全栈/AI 三方向投递场景中使用四件套交付包与本地仓库交叉取证开展实战打磨。**必读附加**　[性能门禁回执](../output/perf-bench/latest.md)。

**2026-12-13 灵动岛与悬浮伴侣全链路深挖精审（30 项跨模块缺陷根因修复）及双端同步**　在 `QuotaView 1.0 + Agent Speed` 复刻基础上完成两轮全链路逐行精审，累计定位并根因修复 30 项逻辑、协议、状态机、计费归因与生产 CSS 层叠缺陷（首轮 19 项 + 二轮跨模块深审 11 项）：统一 `normalizeProviderHistoryKey` / `readScopedProviderHistory` 消除总览与单引擎下钻的数据分裂（含零调用日点击历史占比条下钻回退、多未知源合并为单一 `other`、未定价兄弟通道零窃取已定价花费及 CSV 空白诚实导出、总览圆环与占比条共用 Hamilton 最大余额法严格 100% 对齐、IEEE-754 浮点精度收敛）；补全 `use-agent-pet-telemetry.ts` 对 Antigravity 推理档位后缀（`-high/-xhigh`）、默认无显式模型 CLI（`codex` / `claude-code` / `gemini-cli` / `opencode`）、消歧后缀（`· provider/location 2`）、对称本地/云端隔离及首轮 CLI 订阅实时流零误报每秒美元计费的匹配；修复 Web 11 姿态生命周期定时器取消锁死、Electron 原生浮窗 15s 轮询打断 60s 闲置隐藏、鼠标悬停防原地消失、切模型唤醒及原生 HUD 窄窗弹性省略；加固 `system-status-client` / `statusBadge` 未知 `runtime.status` 前向兼容防白屏；修复生产级 `.os-menubar button:not(.os-island *)` 权重污染与灵动岛展开态对悬浮角色的 `z-index` 层叠压制（`92 > 44`）。69 项 Web 定向单测、3 项 Host 单测、77 项 `pnpm test:desktop`、四包 `typecheck`、ESLint 零警告、`pnpm perf:guard`、6 组 2× Retina 浏览器实测及候选/安装版 `../BetterMe.app` 签名与隔离冒烟全部通过。**卡点**　无（无正式证书重打包导致 macOS 主程序签名身份变化，真机镜像权限按需在正式打开后复核）。**下一步**　在真实多引擎长会话中持续观察实时测速平滑度、60s 闲置自动隐藏与多源日归档表现。**必读附加**　无。

**2026-12-13 3D 多 Agent 工位全局直达与记忆星云 V2（四臂 RRF + 连回原文 + 5KB 前缀装配）**　在顶部菜单栏、`BetterMe Agent` 侧边栏（将 V6/V8 四类职业记忆面板与项目共同理解收口到同一 `共识记忆` 页）、`AI 顾问` 顶栏、对话输入框快捷胶囊、`执行透视` 顶栏双卡、`知识与取证中心` 及 `⌘K` 命令面板补齐 `3D 工位 · 本地圆桌`（支持零任务下直接打开 2–6 席独立模型圆桌）与 `记忆星云` 一级入口；参考开源 `Nebula Memory`、检索结果连回原文与 `MemSearch` 将记忆网络升级为五区工作台：纯本地零 Token 四臂召回（`LEX 词法` + `ACT 激活衰减` + `GRAPH 1–2 跳图扩散` + `PROFILE 画像铁律`）与 `RRF (k=60)` 倒数秩融合、策略切换（四臂融合 / 纯词法 / 图扩散增强）、四臂贡献比「为什么命中？」、外环原文菱形锚点与原文摘录 `<mark>` 高亮 + 改前提案对照 + 一键跳回源任务工作流、0 Token 健康诊断悬浮卡、5,000 B 工作记忆前缀装配条及只读示例星云沙盒。亮/暗双主题浏览器实测顺手修复 3 项溢出与挤压细节，单测、ESLint、性能静态守卫及桌面双端同步构建均已通过。**卡点**　记忆星云「固定」仍存储于按身份与工作区隔离的本机视图偏好，尚未反写 Host 侧检索权重。**下一步**　观察真实多岗位长会话下四臂召回与 3D 圆桌协作体验，按需将视图固定同步回 Host 记忆账本。**必读附加**　[3D 工位 V3 说明](../output/cove-v3/README.md)。

**2026-12-13 Agent 透视 DSH 工作流画布重构与双端同步**　参考 `dsh-workflow-canvas` 将 `Agent 透视 → 工作流` 从单列事件卡片重构为交互式 DAG 画布（`Entry / Subagent / Condition / Lead` 四类顶栏彩条多字段卡、`in ×N` 汇聚与 `prompt / structured / session / 通过 / 打回修复` 端口、并发取证与分字段改写扇出汇聚、受控回环 `↺ ×N` 顶部琥珀反馈轨、缩略图、零 Token `复盘` 耗时条，以及与 `检查点与回退` 时间轴和底部 `NodeDetails` 的双向联动）；无 `trace.digest` 的历史自由对话会话自动折叠生命周期噪声并回填具体输入输出。亮/暗双主题与横/竖排浏览器实测自动修复 6 项显示交互细节，单测、ESLint、性能静态守卫及桌面双端同步构建均已通过。**卡点**　记忆网络「固定」暂存本地偏好，尚未反写 Host 检索权重。**下一步**　观察真实多轮长任务在工作流画布中的分轮浏览与断点分支重跑体验，按需把记忆固定接入 Host。**必读附加**　[透明化与可视化设计](../docs/planning/betterme-agent-transparency-2026-12-12.md)。

**2026-12-13 自由调查原题与三方向复测**　完成真实本机模型原题和合成换题、任务重开、逻辑跨日及学习反例验证。**卡点**　能核对引文位置，仍漏查、错引、漏交成果。实验中的返工下降和固定样例通过均可能误判改进。**下一步**　优先验证通用检索反馈、主张与来源逐条核对、独立换题准入，再评估长期启用。**必读附加**　[本机复测报告](../output/investigation-1213-ixll6J/report.md)。

**2026-12-13 全量架构性能审查与打开/切换卡顿专项修复**　完成全仓四域架构与性能治理及 36 项帧级切换卡顿修复：消除 `body:has(...)` / `.os-desktop:has(...)` / `.studio-workspace:has(...)` 全树样式失效，回收简历设计缩略图（-1,643 节点）、系统设置、启动台、成长与资料库非活跃子树（巡检驻留 DOM 降至 2,472 节点），移除 `AgentSidebar` 逐帧宽度重排动画，将 `captureWindowTexture` 同步点击阻塞压缩 60%+，渐进唤醒 `Atlas` / `Autopilot` 首屏并阻断过期盯盘 `403` 轮询；同步将 Electron 主进程从 986 KB 缩减至 165.2 KB，完成 `RowCache` 行摘要、`advanceRead` 增量同步、混合检索 LRU 及开发态锁退出等待。全仓 `typecheck` 18/18、`lint`、`perf:ci` 15/15、实库浏览器门禁 30/30、1,129 项测试通过，Web 与 `../BetterMe.app` 已原子同步并通过双端隔离冒烟。**卡点**　冷启动阶段 `agent-host` 首次探活外部/本地模型列表（`chatgpt/models`、`understanding/capabilities`）受网络与本地模型响应影响耗时 6~8s（不阻塞事件循环，P50 1.1ms）；应用签名身份随无证书重打包变化，真机镜像权限按需在正式打开后复核。**下一步**　观察真实长会话与多岗位切换下的 HUD 慢请求与首屏模型列表后台缓存。**必读附加**　[实库性能报告](../output/perf-bench/latest.md)。

**2026-12-12 自由对话本机调查** 已接入两处聊天入口，范围限本轮显式选择的目录。真实小模型能跟随源码变化，仍有过早收尾与归属推断。见[能力、验证与限制](../docs/planning/agent-investigation-lab-2026-12-12/phase-one.md)。

**2026-12-12 Agent Cove V2 / V3**　Agent 透视的 3D 工位已接入同组任务与独立本地圆桌，六人能离座走动和共屏。**卡点**　同组视图依赖已有台账的全量读取，本地小模型汇总可能遗漏交付项。**下一步**　检查更大历史下的读取开销与漏项。**必读附加**　[验证与使用](../output/cove-v3/README.md)。

**2026-12-12 Agent Cove · 3D 工位** 已发布独立示例，Agent 透视已接入本地任务并同步桌面。**卡点** 主程序签名身份变化，未测真机镜像。**下一步** 观察实际同根多人任务的回放体验。**必读附加** [隔离验收](../output/cove-v1/README.md)。

**2026-12-12 七轮设计与调查实验**　Web 和主应用已同步，签名身份变化，未测真机。顾问与伴侣共用可补查的调查循环。单轮临时工具需显式开启。**卡点**　真实本机模型依然过早收尾，把测试要求当作实际成效，原生协作只验证了合成题人工转交。**下一步**　先做同权限、可接管、可撤回的原生委托对照，换未见题检验归属和结果。**必读附加**　[七轮设计](../docs/planning/betterme-personal-agent-os-2026-12-12.md)、[实现与验证](../docs/planning/agent-investigation-lab-2026-12-12/phase-two.md)、[本机原题复盘](../output/investigation-v2/实测复盘.md)。

**2026-12-12 桌面备份**。正式版隔离验证后自动保留五个成功构建，已验证本机现有备份。无卡点。下一次本机换包后运行 `pnpm desktop:smoke -- --installed`。必读附加见[保留规则](../docs/planning/desktop-backup-retention.md)。

**2026-12-12 Agent OS 第三轮**。19:10 已核对 Web 与 BetterMe.app 最终包、签名和独立启动，独立账号投影增量、真实 Edge、A2A/MCP、并行调查代码联测通过。卡点为分线程读写曾见 121.42 ms 极值、独立账号冷查询、身份启动在高负载下波动和主程序权限身份变化。下一步同机对照观测，必要时做真实设备镜像授权验证。必读附加为[第三轮报告](../output/reviews/agent-os-third-20261212/report.md)及[并行调查记录](../docs/planning/agent-investigation-lab-2026-12-12/phase-one.md)。

**2026-12-12 Agent OS 第二轮交付**。已优化 15,000 岗位读写、拆分简历任务面板、缩减登录资源并接通 A2UI 1.0，隔离验证 Web 和本机 BetterMe.app。卡点为本机无 Edge，真机镜像授权未验证。下一步在有 Edge 的环境补一项可见 DOM 测试，持续观察独立账号重新分页和定时器偶发抖动。必读附加为[回归记录](../output/reviews/agent-os-next-20261212/report.md)、[配对压测](../output/reviews/agent-os-next-20261212/jobs/measurements.md)与[A2UI 设计](../docs/planning/agent-os-a2ui-2026-12-12.md)。

**2026-12-12 通用 Agent 与个人 Agent 设计**。完成[产品方案](../docs/planning/betterme-general-personal-agent-2026-12-12.md)、离线原型、工程接入草案与隔离实验。卡点为普通对话仍不能自主连到项目理解并带回观察。下一步按同根任务先跑一次只读调查和反例，保持现有逐句审阅与正式采纳分离。必读附加为[接入与验收](../docs/planning/agent-investigation-lab-2026-12-12/integration.md)。

**2026-12-12 Agent OS 分支修复**。26 组问题与复查新增的刷新竞态已修复，最新 Web 和 BetterMe.app 隔离验证通过，旧包已保留。卡点为真机镜像权限未验，主应用签名身份已变。下一步按需验证真实设备授权，关注 15,000 条岗位并发检索延迟。必读附加为[本地验收与逐项定位](../output/reviews/agent-os-fixes-20261212/report.md)。

**2026-12-12 个人技能图授权修复**。补齐此前未覆盖的授权分支。无可用简历时保留输入并等待授权，Host 能接受真实缺少资料时的授权卡。同一请求授权后继续生成和复核实际图表。真实本机 Gemma 用虚构简历同任务验证，授权前 0 次，授权后 3 次调用交付 3 轴、3 条来源。Web Host 已重载，本机 BetterMe.app 已同步并通过隔离启动。同期 `workflow-graph.ts` 类型问题已在 DSH 工作流画布重构中修复。必读附加为无。

**2026-12-12 自由对话复核循环修复**。技能图复核收到实际图表和各轴的来源映射。同一轮最多因交付缺项自动重拟一次，恢复原任务不会重置上限。透视面板区分运行与历史，可直接暂停。暂停后能在同一对话提交新消息。Web 已重载 Host，本机 BetterMe.app 已更新并通过隔离启动。卡点是新包的 macOS 应用签名身份有变化，真机镜像权限待正常启动后验证。下次按需检查普通对话和技能图的真账号交付。必读附加为无。

**2026-12-12 Agent 透明化 V1**。执行记录现在显示具体内容：Host 为每个事件确定性生成「标题 / 目的 / 输入 / 结果 / 改写前后 / 关键数字」，另带记忆唤起（召回条数、直接与关联、5KB 前缀占用与溢出）和上下文压缩（被舍弃清单）。透视面板节点显示内容摘要与逐字 diff；对话里换成实时执行条；简历审阅区新增逐句核对格子；低风险（本机、已答完问题）计划卡倒计时自动开始，可取消并可关闭；透视面板新增尝试时间轴（检查点按状态命名，回退前预览丢弃与 🔒 不可撤销项）、token 化上下文窗口与请求时间线；记忆网络为独立全屏页（知识中心按钮、命令面板、记忆唤起卡片三处进入）。卡点：桌面端 BetterMe.app 尚未重新打包；记忆「固定」目前只存本机视图偏好，不影响 Host 检索；强度是按未使用时间估算，Host 尚无真实遗忘。下一步：把 Host 的技能暂缓和练习毕业规则接入强度函数，再让「固定」写入 Host。必读附加为 [设计与参考拆解](../docs/planning/betterme-agent-transparency-2026-12-12.md)。

**2026-12-11 本地上下文 V9.8–V10.0**。已更新 BetterMe.app。本机 Gemma 4K 实测自由对话一次发送、自动分批、首条预览、38 条原句覆盖与指定经历读取均通过。卡点为无。后续可用新样本复测建议的简洁度和事实口径。必读附加为[分版验收与回退](../docs/planning/betterme-local-resume-v98-v100-acceptance-2026-12-11.md)。

**2026-12-11 V9.4.1–V9.7 求职迭代**。已同步本机 BetterMe.app，894 个 Web 文件一致，隔离启动通过。实际 Gemma 最终英文样本 13.27 秒首卡、21.90 秒全稿，10 次操作到首卡、17 次到下载，完成模拟投递、离线复盘与换题复测。卡点为 60 次短句复测实质改善 21 次，下一步应以新岗位盲评提高写作质量。必读附加为 [验收与回退](../docs/planning/betterme-job-journey-v97-acceptance-2026-12-11.md)。

**2026-12-11 全局 Agent 透视**。系统菜单、伴写、顾问、任务中心共用按账号隔离的执行记录，涵盖 Host 的 13 类任务。彩色泳道、执行树与详情按同一事件联动，支持在同一时间格中切换事件。Web 和独立桌面预览现可拖动面板、节点详情和名称列，窄屏详情可上下拖动。双轮对话已通过真实模型回滚与重跑验证，取证任务从第 9 个事件重跑只重读简历。下一步按业务入口补齐需要重新提供附件和授权的恢复点。必读附加为无。

**2026-12-11 自由对话决策与证据验收**。规划和重新决策均提供可用技能及授权材料清单。缺材料时等待用户，提交产物时核查正文引文和实际卡片。卡点是本机小模型偶尔多选技能或误判证据语义。下一步用同一批留出样本对比选用、跳过和改选技能的交付质量。必读附加为无。

**2026-12-11 V9.4 本机 Gemma 求职走查**。隔离双语求职者已从收藏走到导出、投递补录、离线复盘和独立复测。卡点是英文精修收益低、手改被锁、投递版本和提醒错位。建议先修审阅恢复与事实匹配，再按版本验收。必读附加为 [实测与规划](../docs/planning/betterme-v94-gemma-journey-review-2026-12-11.md)。

**2026-12-11 岗位任务执行透视 V2**。简历工作室「写作助手 → 岗位任务」已接通真实 Host 事件、上下文装配、执行树与分支、纸面逐条核对。隔离 Web 与 Electron 均用本机 Gemma 完成选材、确认、重跑、恢复、审批、另存、重开与返回原稿。目录和远程来源要重新授权，历史回滚不会撤销已提交的写入。证据见 [双端验收](../output/playwright/agent-inspector-v2/)。必读附加为无。

**2026-12-11 自由对话动态验收**。原画布的四段示例可编辑。内置模型先理解本轮目标，按需生成并复核，执行记录可见每一步。三、四、五段合成稿均已通过数量与语言检查。卡点是小模型可能误拒清单、接受未证实经历。下一步用独立正反例持续核对判断偏差。必读附加为无。

**2026-12-11 Agent 后台查岗**。V9.7（04279e6c）已重绑录屏和辅助功能，真机 F8 实时解码、反控和收起预览均通过。新版权限检查已用独立 QA 包验证，更新前可用 `pnpm desktop:permissions --candidate 路径` 检查签名。卡点是本机缺少稳定签名，V9.7 仅支持带窗口预检。下一次正常更新后用 `pnpm desktop:permissions --repair` 按缺项申请并回读，仍需本人确认。必读附加为无。

**2026-12-11 求职主流程 V9.4**。手动准备与合成模型审阅两条 Chrome 路径均已走到独立复测，已同步本机 BetterMe.app 并验证启动。卡点为无。实际用户写作质量和站外提交体验留待真人验证。必读附加为 [V9 验收](../docs/planning/betterme-job-journey-v9-acceptance-2026-12-11.md)。

**2026-12-11 自由对话面试逐字稿**。策略画布绑定原方案，旧占位回复可手动重试。验收已并入自由对话动态验收，四段双语仅为可编辑示例。本机 Gemma 已跑通长对话、练习项目和旧记录重试。卡点为口播时长随文稿和语速变化。下一步视试读反馈调整长度。必读附加为无。

**2026-12-11 V8 职业记忆**。英文单句隔离改写、明确更正自动生效与撤回、职责复用、项目亮点、三次改稿生成候选技能、审阅反馈和复测后停提醒已同步到本机。原有应用保留在 `output/.app-backups/memory-v8.fapy1iwq/BetterMe.app`。卡点为 Ollama 31B 云端合成对照因额度不足返回 402。下一步是用户本人验证真实两岗位的审阅体验，再按需要扩展留出集。必读附加为 [V8 设计与验收](../docs/planning/betterme-memory-v8-2026-12-11.md) 与 `output/memory-v8/acceptance.json`。

**2026-12-11 自由对话逐段注释**。侧栏和完整工作台支持选中文字后就地填写回复，按编号汇总、复核后一起发送。原会话保留批注草稿。截图中的在职状态回答已通过寻岗误跳回归。本机 Gemma 的 7 组对照已完成，见 `output/chat-skill-eval-0WHWFV/comparison.json`。卡点是小样本中仍有一条短信多写了前言，下一步用独立对话继续验证。必读附加为无。

**2026-12-11 V6 本地职业记忆**。已接通项目、审阅、核对问答和面试复盘到记忆层的路径，简历按项目自动核对，原片段漂移时提示复核。已用本机 Gemma 完成跨任务英文写作、3 分钟空闲语义整理、撤回验证与四组实测。V6 已同步到本机，旧包保留在 `output/.app-backups/memory-v6.WEeX1mlD/BetterMe.app`。卡点为模型有时选对句子但保留原文，下一步是改善多句场景的实际改写率。必读附加为 `output/memory-v6/gemma-memory-results.json`。

**2026-12-11 自由对话技能选择**。用户要求由模型根据能力说明选择 Grill-me、AG-UI、组合或直接回答。Host 每轮按需加载选中说明，执行记录展示选择，交互回答沿原任务继续。合成场景覆盖四种选择、暂停恢复和过期答复。首轮真实模型对照已完成，必读附加为无。

**2026-12-11 职业记忆五版闭环**。知识库可管理更正、项目证据、双时态偏好和指标核对 Skill。定制写作可选同一简历的项目记忆并重新确认本人贡献。已验证更正跨版本、Skill 回退失效和项目来源撤回，发行包通过签名与隔离启动。该版已同步，并在 V6 中继续演进。必读附加为 [记忆架构调研](../docs/research/betterme-context-to-memory-sleep-framework-2026-12-10.md)。

**2026-12-11 Agent 悬浮人物遥测**。Web 和 Electron 共享已绑定模型、AG-UI 阶段、工具状态、速率和费用读数。Web 侧栏打开后按剩余工作区定位，Electron 保持置顶并加载同源人物立绘。本机 Gemma 隔离实跑验证了运行中的速度环、结束后的请求均速及折叠执行记录。今日费用沿用账号用量，网络使用主机接口计数，性能以同模型近期速率为基线。

**2026-12-10 自由对话实时执行过程**。AG-UI 按当前轮次展示已核对的开始、模型调用、校验、失败和恢复，已有工具回执显示具体状态。回复完成后执行记录折叠，保留同一轮的失败与恢复。隔离浏览器实跑 Gemma，一次受控截断后原任务恢复成功；真实账号数据未参与推理。

**2026-12-10 Agent 伴侣 AG-UI 执行记录**。正常发送与原地恢复订阅真实任务阶段，消息下方按需展开执行时间、模型调用和已上报的 token；旧消息可按账号和线程读取保存的事件。浏览器已对标注的历史回复核对三个执行阶段，未重发原会话。

**2026-12-10 本地 Gemma 澄清回答恢复**。真实任务回执显示 Ollama 在 4096 token 上下文中多次返回长度上限与空正文。原地恢复采用精简提示，保留原对话材料和模型绑定，关闭本轮推理输出。输入框再次发送同一份草稿时复用原任务。合成表单经本机 Gemma 复现后在同一任务成功恢复，输入由 3627 降至 366 token。真实会话仅核对脱敏元数据。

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
