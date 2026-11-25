# Active Context

## 当前焦点

自动化工坊：默认按阶段浏览工序，保留环形视图。Web 与 Electron 共用组件；下一步在已安装的 macOS 客户端复核窗口布局。当前 Linux 工作区无法更新本人安装的 BetterMe.app。必读附加：无。

岗位地图：工作地图将城市参考圈与办公坐标分层，按每岗最高精度联动列表。无可靠城市参考不绘点。下一步在用户索引中核对实际覆盖；未改采集权限。必读附加：无。

预览采集：无显示服务的 Linux 使用无窗口 Chrome；有图形桌面的环境继续显示窗口。下一步：从用户原查询断点继续；平台自身的登录与访问限制仍有效。必读附加：无。

网页版招聘账号使用本机官网标签页，复制正文后交给岗位草稿。下一步：本人核对并保存所选真实岗位；未使用个人账号验收。必读附加：无。

私有预览的招聘搜索请求已接入现有预览票据；服务端实测能力接口返回 ready。下一步：用户在已登录预览中验证目标平台的实际采集；沙盒未使用用户招聘账号。必读附加：无。

岗位采集空入口已改为官网发现或来源配置，未连接时引导连接。下一步：在已登录用户会话选择目标岗位收录；未写入测试岗位，未验证需个人登录的平台。必读附加：无。

v0 岗位索引连接：已修复读取线程无 window 导致预览地址被拒；浏览器经真实 Worker 成功读到 revision 0 的空索引。下一步由用户在已登录的 HTTPS 预览页刷新重试。当前卡点：需招聘平台个人登录的交互采集未在沙盒验收。下一步由已登录用户从预览尝试目标岗位来源；预览设置见 README.zh-CN。必读附加：无。

2026-11-23 用户要求将本轮 Agent 重构整理为一次本地提交：范围包括任务 SQLite 日志/心跳增量、共享收尾预算、运行生命周期、领域执行器及相关测试/报告（44 文件）；沿用最终 Host 260/260、类型/Lint、双端 11/11 结果。此前各片“未提交”描述是阶段时点记录；本次仅提交，推送另行执行。下一步保持第七片停点。

2026-11-23 有界输出执行器第七片完成：在 Mac 原工作区将 JD OCR/JD intake/职业指导/Studio analysis 的四段重复循环合并到 `bounded-model-executor.ts`，沿用单次准入发送；OCR 每次先重验原图再计费，Studio 保持派送前/正文落盘后/交付时上下文复核，原限制与修复上限保留。主内核 1785→1675 行。首轮暴露创建入口缺导入已修复，最终 Host 260/260、类型/Lint、双端 11/11。未改个人数据、调用真实模型、替换安装版或提交推送。下一步对话/精炼与 Inventory 执行入口、并发增长及真实升级回退。必读附加 `docs/reports/agent-bounded-executors-2026-11-23.md`；第六片历史与接口背景见 `agent-domain-executors-2026-11-23.md`。

2026-11-23 多轮任务预算第五片完成：JD 匹配/模拟面试用共用页/下一决策最低预算、真实最近耗时预测、根与账号短期收尾保留，预算拒绝精确留请求且不计未派送工具；仅页不足允许一次收尾纠正，人工面试相位不改变。Studio 评委按固定首次页/角色评估与来源预后验/终审复核最低成本准入，不用最后一槽开启死端角色，完整报告最终核验后才发布；原 replay key 不变。6 新测试、2 旧断言改进，Host 260/260、类型/Lint、双端 11/11。仅本地隔离验证，未实迁数据、安装替换或提交推送。下一步提取分页决策/委员会领域执行器及真实模型、并发增长/升级验收。必读附加 `docs/reports/agent-multiround-closing-2026-11-23.md`。

2026-11-23 执行生命周期第四片完成：恢复原 Mac 工作区后接入 `TaskRunLifecycle` 统一 11 路执行的运行代次/授权、定时器单飞、停止/资源释放、手动组暂停、孤立运行恢复和关机排空；模型派送前统一租约复核，已持久准入不退款。四个失败复现（启动关闭竞态、关闭导出锁泄漏、暂停导出租约遗留、准入后关闭仍派送）修复，组暂停单档案导出失败仍终止其余选中运行。Host 254/254、类型/Lint、双端 11/11，未更新实际用户档案、安装版或提交推送。下一步其他循环任务统一收尾预算/预测及领域执行器拆分、扩大并发基准与真实升级回退。必读附加 `docs/reports/agent-run-lifecycle-2026-11-23.md`。

2026-11-23 任务存储第三片：完成真实本地 SQLite 三组 0/24/100 无关历史、5/263/787 KB 快照基准。纯心跳改为同库活动增量（精确快照/代次/修订绑定），每 2 秒不重写完整档案；正常检查点事务合并，冷启动合并补导出并保留既有恢复逻辑。3 次心跳目标 JSON 写入分别 16,293/790,437/2,363,301 B→0，读取亦归零；延迟未稳定改善。真实隔离子进程强制退出及二次导出故障恢复、旧 schema 1 无损升级及 schema 2 缺权威表拒绝通过。Host 249/249、类型/Lint、双端 11/11；磁盘约 62 GiB，未实迁个人数据、安装更新或提交推送。下一步运行租约/活动计量/停止与恢复生命周期拆分，扩根并发存储基准与其余循环任务的收尾预算。必读附加 `docs/reports/agent-task-heartbeat-benchmark-2026-11-23.md`。

2026-11-23 任务存储第二片：默认 `TaskJournalStore` SQLite 权威事务保存完整任务、实际用量、归属、检查点和紧凑摘要；JSON 改为带待导出标记的兼容副本，缺失自动恢复，旧写冲突或权威库缺失明确停止。一次性校验迁移、空间预检及中断回滚，项目批次续执行和已提交预订导出失败不派送、不退款通过。最终关联 Host 246/246、类型/Lint、双端构建 11/11；仅隔离数据，未实际用户迁移、提交推送或安装替换（磁盘不足 1 GiB）。下一步不同规模/写频的存储基准、高频写放大与执行生命周期拆分、升级/回退验收。必读附加 `docs/reports/agent-task-journal-2026-11-23.md`。

2026-11-23 下一片任务存储阶段一：`TaskArchiveIndex` 将任务身份/根/父/作用域索引持久化 SQLite，正常根准入、读取与心跳不再扫描无关历史；JSON 仍为唯一任务原始账本/检查点，旧档案首次导入保持字节，缺失计费子档案和原位改归属拒绝而不退款。24 历史任务场景无关 stat 480→0，扩回归发现无工具且缺必要材料时固定回执空转，已停止保护。最终 Host 230/230、类型/Lint、双端构建 11/11；未实迁用户档案、提交推送或替换安装版。下一步事务性任务检查点/用量单权威迁移（含恢复回退和基准）、全局摘要读路径与执行生命周期。必读附加 `docs/reports/agent-task-index-2026-11-23.md`。

2026-11-23 用户选择核心优先：普通简历和项目理解 Agent 共用持久账号收尾租约（根账保护、SQLite 原子准入、心跳续租/暂停释放/30 秒过期），最近三次决策实测耗时用于主动收尾，配置模型缓存按租约持有者与空闲 LRU 管理。旧版四个关键缺陷红后修复，最终 Host 120/120、类型/Lint、双端构建 11/11；真实个人模型、已安装 ASAR 与 Vercel 未验证/替换，尚未提交推送。下一步根账/检查点渐进 SQLite 迁移、扩其他循环任务、预算呈现和真实质量矩阵；前端宠物及 ChatGPT 路由另片。必读附加 `docs/reports/agent-resource-lifecycle-2026-11-23.md`。

2026-11-22 普通简历 Agent 收尾与续执行：共用现有根/账号预算计划，按下一次决策及动态源版本复核准入探索、限定搜索文件数、按资格与收尾成本限制构建修复；已明确恢复同任务时可复用经重新计算匹配的固定成功读取，动态/未完成结果不复用。Host 83/83、Web 28/28、类型/Lint、双端 11/11；候选简历另存且未采用。普通 Agent 跨任务持久预留仍待，当前 ASAR 安装版未替换（磁盘/打包限制）。下一步独立真实质量矩阵、通用预留及普通打包验收。必读附加 `docs/reports/agent-career-closing-2026-11-22.md`。

2026-11-22 官方 OpenAI Sign in with ChatGPT DevKit（`@siwc/local` + `@siwc/react`）已接入 BetterMe Agent 与桌面端：引入保留官方 LICENSE/通知/品牌 SVG/OFL 字体的 `packages/siwc-local` 与 `packages/siwc-react` 工作区包，将 `apps/agent-host/src/chatgpt` 迁移至官方加密 v3 存储（Electron 主进程 `safeStorage` IPC / macOS Keychain AES-256-GCM / Windows DPAPI / Linux libsecret，拒绝明文回退，不暴露凭据且不静默切换付费 API），并补齐真实 token 用量回传。前端参照官方 `composer-plan-usage` 视觉实现浮层模型与套餐选择器 `ChatGptComposerMenu`（三级脑形图标、模型勾选、蓝色 ChatGPT 套餐切换开关、官方 `#e5f3ff` `ChatGPTUsageIndicator` 与 `Manage usage ↗`），挂载至 `AgentWorkspace`、`AgentCompanion`、`ProjectUnderstandingPanel`，并在 `DesktopSettings`（模型与推理）及 `AgentTopBarStatus` 同步官方 `ChatGPTConnectionCard` / `ChatGPTRecoveryNotice` / `ChatGPTRecoveryDialog` 与 Electron `desktopApi.openExternal` 外链打开。终验通过：全仓类型 20/20、Lint 0 告警、ChatGPT 后端/UI/桌面加密 44/44、桌面 27/27、运行时 13/13、双端构建 11/11 及隔离 Chrome 亮/暗色与设置页截图核验（0 页面错误/0 缺资源）。未用真实个人 OpenAI 账号完成线上 OAuth 或替换既有 asar `BetterMe.app`；下一步可在本地启动最新服务并由本人使用真实 ChatGPT 账号完成登录实测。必读附加为无。

2026-11-22 第九阶段真实矩阵及工程回归完成：复制锚点版 1/4，显式 `draft_from_anchor` 版 4/4（同模型同题三支持 3/3、未知 1/1）；模型/工具 17/12，观测全覆盖，零失败工具/重复读取，三精确草稿待审、未知追问、原稿不变。Agent 自主选路，允许构建/复用均选择直接读，不能冒称真实造工具或泛化质量；非法锚点/引用仍拒绝，Host 类型/Lint、最终关联 154/154 通过。磁盘约 2GiB，双端构建待释放空间。下一步扩实际能力需求案例及重复样本、语言本地化。必读附加 `docs/reports/agent-decision-recovery-2026-11-22.md`。

2026-11-22 第八阶段：普通简历 Agent 的决策预算、最低挂载输入、每轮观测与收尾提示可见；同轮精确固定读取复用真实原回执，不增证据/不收费，动态源仍复核。普通决策与造工具返回以及每次实际资格/输入/源版本验证可审计；迟到回执不变公共修订号，未完成不算成功。合成重复读取 4 模型/2 工具（原逐次 3 工具）；组合构建/复用缺测 5/1 降至 0/0，最终关联 152/152、Host 类型/Lint、双端构建 9/9。Ollama 仍未连通，不宣称真实模型质量或实际 token/耗时节约、未更新安装版。下一步本人指定本机模型进行自主决策质量对照。必读附加 `docs/reports/agent-decision-quality-2026-11-22.md`。

2026-11-22 第七阶段首片：普通简历 Agent 可选 `review_evidence` 只读组合既有 JD 拆解/字段/材料及当前合格版本的实际输入回执，分离本人陈述和团队背景、未确认项，不创事实或证据。独立合成评估直接读取/首次构建组合/重启复用/团队未知均通过；模型/工具账 5/4、8/11、6/6、6/4，简单直接更省，复用比构建少 2/5。最终关联 150/150、Host/契约类型/Lint、双端构建 9/9；真实 Ollama 11434 仍未连接，已新增三能力条件独立真实评测入口且模拟 SDK 通过。未更新安装版、未使用私人数据；下一步优先本人本机真实模型选择与质量实测，不冒称泛化语义质量或持续 CLI 完成。必读附加 `docs/reports/agent-capability-composition-2026-11-22.md`。

2026-11-22 第六阶段首片：普通简历 Agent 按任务授权发现 `material-lines-v1` 可用版本、缺输入/权限/预算/不可用等状态；优先明确授予并验证的版本，重复构建不再生成和资格检查，使用结果实际输入验证及原子验收前复核。合成首次有重复和未知请求仍仅 1 生成/1 构建，重启新任务显式授权复用 0 生成/构建并验证新材料；最终关联 135/135、Host 类型/Lint、双端构建 9/9。未开新配方/任意工具/原生长会话、未调用真实模型或替换安装版。下一步真实本地模型在非私有材料对照自主能力选择与质量；必读附加 `docs/reports/agent-capability-discovery-2026-11-22.md`。

2026-11-22 第五阶段首片：普通项目调查无损投影重复目录清单，实际供应商缓存输入计量修复；三组 6 个合成配对任务证据评分一致、每任务 3 模型/5 工具，紧凑组同回执规划字节减 23,356（11.74%）。最终关联 122/122、Host 类型/Lint、双端构建 9/9；扩展版矩阵 HTTP fixture 本机监听 EPERM。真实本机 Ollama 11434 连接失败，已完成独立真实 A/B 入口及比较器但未跑真实模型，无长会话/实际 token 降幅宣称。下一步本人启动本机模型后用三题 A/B 验收效果；必读附加 `docs/reports/agent-context-efficiency-2026-11-22.md`。

2026-11-22 第四阶段首片：外部 native 任务派送生命周期、单飞和撤权已落地；抢占任务槽先于账号预算，取消排队者及时结束且不跨越前序进程清理，释放/登出/关闭取消对应调用，迟到结果不能采纳。成功物理派送独立 Host 回执标明 one-shot-isolated，供应商会话 ID 仅内存校验，不跨轮复用。最终关联 90/90，源 Lint、双端构建 9/9；真实模型/原生长会话仍未验证，现有安装版与运行进程未替换。下一步在本人授权的非私有样例上验收真实文本传输与可控持续会话的能力及收益；必读附加为无。

2026-11-22 第三阶段首片：外部底座绑定按任务/交互租约/授权隔离，释放或失权不能再派送；项目读取协议只接受当前任务 grant，未挂载时禁止证据分页，跨任务 grant 在工具前拒绝。Host 上下文编译只重送有界整条回执，保留原样消息、证据、索引与原始审计；按本地规划字节/预估 token 上限校准并在派送前停止，保留同轮恢复。108/108、类型/Lint、最终双端构建 9/9；真实 CLI 仍逐次隔离，无原生长会话或工具权限放开，未调用真实模型/替换安装版。下一步真实受控任务对照和外部会话协议的独立验收。必读附加为无。

2026-11-22 继续统一 Agent 执行入口：每账号 SQLite 当日模型派送/内核工具准入账统一服务三个 Kernel 命名空间与既有训练、代码实验、能力生成、PDF 翻译和隐私模型适配；账户剩余额度纳入项目调查/收尾规划，根账仍独立。账户显式修订授权 API；默认不设新限额，新增账从启用起算，不迁移原历史。137/137 关联、类型/Lint/双端构建 9/9；新增 HTTP 账户隔离断言因本机 listen EPERM 未验。未重启或打包安装版；下一步账户预算交互，分任务的外部 Agent 持续会话与原生权限边界及真实质量验收。必读附加为无。

2026-11-22 本人明确继续做 Agent、不是工作流。首版：13 个任务类型的创建/执行路由集中到 TaskDefinition 注册表；项目理解根据目标、实际观察和剩余资源调整调查重点，同轮完整重复 list/read 复用原回执不新增调用，失败/截断不假复用，新轮可重新调查；原授权、版本复核及预算/断点机制均保留。最终项目+盘点 28/28，广泛相关测试 161 项通过、5 项本机监听 EPERM 未验；双端构建 9/9。真实模型未调用，旧真实任务未重启，旧安装版未替换。下一步新 Host 下本人发起真实项目验收，再分批迁移绕行入口与预算。必读附加为无。

2026-11-22 已按本人要求迭代 Agent P0/P1，首个生产消费者为项目理解：根账动态收尾预留、逐项批次准入（搜索限定返回文件数）、重复观察收尾及阶段成果；内核保存已验证工具批次游标、未提交模型结果标记，同轮显式恢复或仅整理，未完成的只读重试真实入账，旧部分检查点兼容。UI 展示实用量/预留/核验需要、调整共享额度与新补充独立入口，未提交草稿保留。合成 8 工具额度下 4 次交付、6 次完成确认；重启、并发争抢及未知结果回归通过。最终关联 110/110、源码 Lint、双端构建通过；HTTP 与桌面隔离 QA 各一项本机监听 EPERM，桌面其余 23/24。旧安装包为 asar，上一轮发行依赖访问被拒且磁盘仅约 1.1GiB，未替换；现有真实中断未自动调额或恢复，需本人重启 Host 并明确继续。下一步真实旧任务 40 证据同轮续跑验收，后续再扩展全任务策略、目标覆盖规划和可靠模型回执重放。不声称全部 P2 已实现。必读附加为无。

2026-11-22 用户要求设计预算感知、任务收尾及断点续执行机制。真实中断回执：5/12 模型、30/30 工具、69/600 秒、40 段证据、9 个不同文件版本，其中 21 次探索（13 list、6 read、2 search）、9 次版本复核；未生成摘要。定位为批次只逐次硬校验、下一模型前先复核而后判断 synthesisOnly、继续入口调用 beginProjectTurn 重置当前轮检查点。建议保留共享根账/显式授权，增加阶段预算与动态收尾预留、批次准入、可交付部分结果、持久步骤回执、同轮续跑路径；不降低来源复核保障或静默加额度。当前仅设计、未修改业务代码，待本人确认实施。必读附加为无（本主题继续查看 kernel/service.ts、kernel/project-understanding.ts、既有根账约束）。

2026-11-21 用户进一步要求 Agent 具备真实执行可视化、上下文可审计、提交后清空草稿及专业提炼而非原话拼接。本轮定位 `task.events` 未投影到旧 project.events，已实接内核回执、授权取证文件/行号、模型返回用量及上下文准备计数；伴写显示实时回执与 Agent 整理，历史默认折叠，不再把未采用文字标红为修改，也移除原样复制补充为候选的捷径。确认项目背景不等于确认个人贡献，因此移交只带已提交补充并保留独立确认。接受后清空输入但保留原证据，未确认请求保留草稿。首次联合回归 134/134、最终前端 75/75；后续真实模型质量仍待新 Agent Host 验证。当前 5179 仍是原进程，实际记录仍为旧 6 次未计量，需无运行任务时重启再发新请求。此前打包依赖仓库访问被拒绝，现有 BetterMe.app 未替换；不绕开权限。必读附加为无。

2026-11-21 简历 Agent 标注修复：定位到今日 Codex 已有 6 次成功调用、旧适配器丢弃完成事件中的 usage；已接入实际输入/输出 token 至账号计量，缓存输入不重复累计，未上报显示未知。项目理解的标题、四步进度、资料折叠区、对话卡片和独立输入区已调整，授权与确认不变。相关首次 83/83、最终前端 35/35；实际在途 Agent Host 需要加载新版本后由本人发起新轮验证；历史未计量 token 不回填。必读附加为无。


2026-11-21 简历页「后台寻岗」已接入本机岗位服务的持久任务：本人确认岗位/核心技能/地区与外企、少出差偏好后开启；关面板、切工作区仍探索，暂停及重启可恢复。本机全网页独立验收全国 C#/.NET 两轮，相关在招职位从 7 家 11 条增至 9 家 13 条，其中明确低频出差且核心技能符合 1 条、外企依据及核心技能符合但出差待确认 4 条，其他 8 条作为相关线索，不发高匹配提醒。未读跨页面保留，查看原文和显式确认公司来源后才会启用采集。当前焦点是从用户真实简历自行开启；停车点：服务未运行时等待下次启动，网络与官网披露影响结果，出差未知需人工确认。双端构建、真实独立浏览器及冻结桌面成品验收通过，桌面已同步。下一步按实际提醒审阅并选择公司。必读附加为无。

2026-11-21 简历页岗位查询新增 Agent 多轮官网探索。首轮以既有公开入口获得候选，后续保留已访问链接与结果，按当前简历改写查询、沿公开目录与招聘站链接进入新公司，核对实际职位与招聘开放状态，并尝试生成可选的公司采集来源。真实浏览器全国查询首轮 8 家，自动续查两轮后共 10 家、17 个来源显示开放的岗位，新增科磊上海、徕卡显微系统苏州。当前焦点是等待用户查看并选择相符公司；公开网页读取受实际网络及站点结构影响。必读附加为无。

2026-11-21 简历页岗位发现已扩至五条公开搜索渠道。在本地结果点击「扩大到全国找更多公司」可比较多个招聘方原文，筛选有集团依据的公司，逐家选择采集。空库实测上海扩全国合并返回 7 家 15 个已核对岗位。地区、时效、渠道限流会影响返回数量。下一步按用户主动选择的来源刷新，必读附加为无。

2026-11-21 「按简历找岗位」已放到简历页顶部。用户导入后主动点击即可在原页按当前版本的方向、技能、地区与偏好查询企业招聘原文，收录单岗或启用支持的公司来源。冻结版浏览器验收以空索引核对到上海一家公司的三个职位，手机和桌面均已走通。回归入口为 apps/web/tests/resume-official-jobs-entry.test.ts。

2026-11-21 已修复直接打开简历工作室时的空白预览。原标注窗口 1424×1067、助手展开的纸张可见高度由 0 恢复到 691 像素，窄屏编辑与预览也均可在各自面板内滚动。继续此项可运行 apps/web/tests/resume-workspace-height.test.ts。必读附加为无。

2026-11-21 本地岗位地图和简历推荐支持从当前简历发起跨公司搜索。在空白索引中实测找到上海 Polymer Capital China 与深圳 WATI.io 的在招原文，并验证单岗收录、公司来源启用及刷新后的去重。公开搜索覆盖有限，未披露的出差和企业归属留待核实。下次可按使用者选择的地区与主技能搜索。必读附加为无。

2026-11-20 用户授权推送 Agent 可靠性修复，提交 `4e0c2e67fe5548c4439b9f4648346c10eab4d94d` 已推送 `origin/agent-os` 并核对远端 SHA 一致。78 个相关源码、合成评测、回归与验收报告文件已提交，其他本地研究草稿及历史项目笔记继续保留。Actions run `44749994563` 已开始执行，结论待确认。当前焦点是按远端测试结果继续维护可靠性基线。必读附加为 `docs/reports/agent-reliability-closure-2026-11-20.md`。

2026-11-20 本轮已关闭已发现的简历 Agent 可靠性故障。正常文字任务经完整选材、字段绑定的本人确认、逐条证据审批与独立版本保存，模型短编号选择由 Host 落到真实来源，截断可安全进入人工复核。最终冻结源码实测三组两轮 6/6、12 次实际模型返回均完整，项目原句三组 3/3、24/24 工具和 6/6 Token 回执。裁判三组 32/32 组合判断吻合，原模型 25/32，24 条非支持材料中零误自动通过。全仓主组 5301/0、20 条件跳过，质量组 88/88，最终专项 84/84，双端已构建并同步相邻 `BetterMe.app`。当前无本轮已知验收卡点。下一步按实际使用反馈增加独立留出案例及经授权的材料评估，现有结论限本机模型和合成数据。必读附加为 `docs/reports/agent-reliability-closure-2026-11-20.md`。

2026-11-20 追问是否全部修好，新增同名项目回归：同账号、同工作区、同项目标签和同名文件、两个独立项目标识，跨项目授权读取及引用均被拒，分别确认并重启读回两份正确材料；原句、更正、简历定向修改相关专项合计 37/37。真实简历两轮改写仍缺完整通过记录，前次停在首轮原简历引用校验；独立模型表现与裁判误判仍是评估事项。下一步核对完整两轮真实改稿及跨多个独立样本的语义覆盖。必读附加为 `docs/reports/resume-agent-reliability-2026-11-20.md` 和 `docs/reports/agent-runtime-knowledge-evaluation-2026-11-20.md`。

2026-11-20 已把同一个仓储项目接入自研运行时、项目证据和模型版本评测。任务通过真实进程重启和重复确认验收。明确索要原句时，模型选取已授权行，Host 重读、核验并生成证据，推断和未知分列。独立模型 × 提示 × 检索版本八格为 2/8 全对，所有格均能检索到材料。下一步用其他独立项目检验语义漏项、错归属及两轮简历修改后的证据保持。必读附加为 `docs/reports/agent-runtime-knowledge-evaluation-2026-11-20.md`。

2026-11-20 简历 Agent 可靠性已加入本地评测。定向修改按句序保护已确认内容；新采集可按模型返回核对耗时和 token；固定裁判样本与真实本机改稿分别出结果。Gemma 裁判全体吻合 5/12，两例误放。真实改稿首轮只改对了 Redis 的文字，却因漏引原简历句而被拒，未进入第二轮。下一步优先验证如何可靠带上原句和新增材料这两类引用，同时保持逐句审批。必读附加为 `docs/reports/resume-agent-reliability-2026-11-20.md`。

2026-11-20 四阶段职业闭环实现已合并并推送 `agent-os` 至 `6890c05e80722ca463856677da2b266ba39e172d`。当前岗位原句、证据贡献、首答与独立复测、可取消增量推荐、任务状态、建议及实际行动、正式简历版本和反馈回放已贯通。桌面与 Web 构建通过并同步相邻 BetterMe.app；本地全仓与最终专项均通过。CI #268 已全绿，Windows / Edge 主测试 5277 通过、23 条件跳过；旧委员会失败用例 ok 674 和新恢复档案浏览器用例 ok 4016 均通过，四个平台桌面包及 Linux 构建/Docker 成功。真实求职结果需本人逐条授权后积累；合成评估不得当作录用效果。

2026-11-20 用户要求先固化恢复档案下载浏览器回归，再完成第二阶段。已把实际下载与恢复纳入 pnpm test，并用合成材料贯通「这条要求，我能用什么证明」，覆盖工作材料、独立换情境复测、撤回、更新推荐与旧版本回看。当前本地 agent-os 全仓、Lint、类型、Web 与桌面构建通过。该切片为本地交付。下一阶段沿相同证据规则做多方向推荐与 Agent 首屏。必读附加为无。

2026-11-20 简历编辑新增「针对岗位替换一条经历」，保留本机初选、一次分工追问、本人审阅后另存岗位版。九个虚构场景的逐项结论与可读成品在 `docs/reports/resume-replacement-comparison-2026-11-20.md`。默认选材对同义表达仍会漏选，可选模型曾跨岗位错选真实经历。下一步若扩评，应观察较长简历和招聘者盲评。继续本项的必读附加为上述报告。

2026-11-20 本地开发已接通岗位原句、工作材料、独立换情境复测、按方向切换推荐和机会行动复盘。浏览器与 Electron 已验证关联、撤回、重开和训练交接；跨文档恢复已修正 A→B→A 后旧判断复活的问题。当前验证范围是合成岗位、简历和固定模型回应；扩大评估需要经本人同意的实际复盘样本。本轮未发布。下一步以留出样本评估首选行动是否合适、用户纠错后推荐是否改善。必读附加为 `progress.md` 的「从岗位原句核对证据与安排复测」。

2026-11-20 面试复盘跟进已在本机完成。演练与证据 → 面试复盘与回放支持按原笔记核对材料、练习表达或暂缓；回到同一版简历可继续复测和后续面试观察。无当前卡点，下一步可从本机预览观察实际使用反馈。验收与截图在 output/playwright/interview-loop-20261120，本机体验包在 output/interview-follow-up-preview-20261120/BetterMe.app。本轮必读附加为无。

2026-11-20 第一阶段可靠性修复已推送至 `origin/agent-os`，提交 `7564c43`。Agent 岗位与简历材料关联、浏览器导入前草稿、跨窗口简历恢复、岗位线程故障状态均已验证。本地双端构建、全仓、桌面与运行时通过，Actions #267 整轮成功，旧 Windows 失败用例在日志中为 ok 666。第一阶段已结束，下一阶段可按审查规划贯通 JD 要求、能力证据与复测。相邻旧 BetterMe.app 路径在最终同步前不存在，最终版本用隔离的 macOS arm64 打包副本烟测。必读附加为无。

2026-11-20 已完成当前 b9c5e77 全仓范围的重点代码审查，交付 docs/reports/career-core-and-agent-review-2026-11-20.md 及两张合成界面截图。本轮止于审查与规划。卡点是 Windows / Edge 检查失败，原因待定。下一步优先处理冷启动草稿竞态、岗位切换及推送覆盖，再修正能力证据语义与复测有效性。继续本次审查的必读附加为上述报告。

2026-11-20 用户授权推送 Cesium 优化，已提交 `b9c5e77b5b90a312a4e27586a1c7bb45e83764d8` 至 `origin/agent-os`，远端 SHA 一致。推送前地图专项回归 29/29 通过，前轮完整验收及桌面同步见 progress。GitHub Actions #44646934360 正在执行，上一提交的 CI 为 macos-x64 打包失败、Windows 检查取消，其余所列平台打包/构建成功。必读附加为无。

2026-11-19 Atlas Cesium 优化已落地本机 `agent-os`：修复实际入口绕过三维引擎，按视野聚合来源岗位坐标，跨引擎共享相机，恢复三维地址选择、周边企业与按需瓦片状态。使用隔离 Chromium 验证 5,000/15,000 条合成岗位、实际本地模型瓦片、聚合点选、街道底图回退及 390px 触控布局；双端构建并同步相邻 BetterMe.app。详细回执见 progress 对应记录。必读附加为无。

2026-11-19 用户授权将本轮按需训练、职业任务关联和复测推荐推送到既有 agent-os 分支。README 已更新使用流程；本地全量测试主组 5,178 项通过，另有 PDF 1 项与简历质量 64 项通过，类型、Lint 与双端构建通过。已将提交 `4d9ef795844f904909320e15846ef259f19dd5ea` 推送至 origin/agent-os，并经远端 SSH 查询核对 SHA 一致。远端 CI 状态待核验。必读附加为无。

2026-11-19 晚间已启动当前 agent-os 开发服务。Web 5173 与当前源码的 Agent Host 5179、岗位服务 5178 已就绪，健康检查均为 200。旧开发 Host 已重新启动以使用最新复测推荐代码，侧边浏览器申请打开 AI 顾问页（应用返回 queued）。下一步为用户实际体验训练工坊。必读附加为无。

2026-11-19 现有训练工坊已接通异题复测后的下一练。Agent 对照首答、本人改写及其发生时间、换题作答和站内帮助记录，为下一项目标给出逐条可核对的理由。用户采纳后按推荐的目标和练法生成新题，职业任务可主动保留本轮证据及建议。下一步可依据实际学习者反馈评估多轮使用的效果。必读附加为无。

2026-11-19 训练工坊支持已提交开放题的定点点评和本人改写。目标和题目决定观察重点，英语语法、工作沟通和设计取舍共用入口。点评绑定原题、原答与生成练习的本机模型版本。本人保存的改写可以作为受助来源进入补练，独立首答和复测时间各自保留。已关联的职业任务支持分别存下原答、点评或改写后的记录。阶段范围是文字作答；长期掌握仍需独立换题观察。

2026-11-19 工坊已把通用练习生成接入现有职业 Agent。普通入口可只填目标，本机模型选择练法、生成材料、安排换情境复测，用户可在生成前调整练法。排序、数值、JavaScript 单参函数和开放表达可组合；作答后按步骤核对，选择具体原答可带着版本、提示记录和证据生成补练。旧版本及职业任务回写兼容。Web 与 Electron 合成账号已跨端验证编辑练法、代码运行、按原答补练。现阶段代码限受控标量函数，工程项目运行和英文口语录音评估仍待扩展。下一步从真实使用反馈判断最需要增加的底层交互。必读附加为无。

2026-11-19 职业学习与按需训练首期闭环已落地 `agent-os`。JD 原句选择后，用户确认能力目标并绑定已采纳计划里的具体任务与验收项。Host 从当前账号存储解析关联、冻结题目版本及计划来源，Ollama Agent 负责诊断和设计，QuickJS 和独立规则核对练习。24 小时后换题，原答、题目版本、提示使用和检查结果可回到原任务；计划替换后旧任务仍可查看并保存复测证据。实际隔离浏览器首练、Electron 同账号换题复测及原任务复盘均通过，0 页面异常；本机 Gemma 真实生成三次调用、7 组沙箱校验、两题不同。Lint、16 项类型任务、9 项双端构建、最终定向 Web 51 项与 Host 13 项、桌面 24 项、运行时 13 项、已装 Electron 主进程和 preload 烟测通过。本机 BetterMe.app 已同步 623 项资源；最终资源摘要为 `80d0b8176e1c725ede7d6d2b372f8c36a6283cacae80be8ed35422d6ffa4ddba`。本轮卡点为真实 C# 项目沙箱、阅读资料版本及跨岗位能力聚合尚未扩展；无个人资料或远端发布变更，未运行全仓单测。下一步继续扩展同一业务链路。必读附加为无。

2026-11-19 `agent-os` 已跟完原 Actions #263 的 Windows 失败，修复提交 `a65a464` 的 Actions #264 整轮成功。两项失败均为测试夹具，分别是写死 macOS 岗位索引路径和单请求 HTTP 截止时间。Vercel 的两次预览都在 Buildah 复制源码后编译 `core` 时报告 TS2307。按 Buildah 的目录筛选规则重放，原有 47 个包文件仅进入 3 个，复现日志中的缺模块错误。已完成本轮 CI 修复和部署诊断，Vercel 预览仍需按实际构建上下文验证修复。必读附加为无。

2026-11-19 `agent-os` 本地审查的 2 项 P1 和 8 项 P2 已修复并验收。桌面招聘浏览器共用网络设置并写入私有目录，退出等待浏览器和 Agent 用量，跨来源同步核验一次性授权。工坊暂停后台轮询，朗读、DOCX 照片和旧壁纸都通过回归。本机 `BetterMe.app` 已同步 623 项资源并留有完整回退备份。卡点为 Windows 和 Linux 实机尚未验证。下一步核对本次提交的远端 CI。必读附加为无。

2026-11-19 第九轮 P0 回归清零、安全加固、静态资源瘦身与 CI 门禁收口（本地 agent-os）：
- P0 回归与模块探针修复：[atlas-workspace.test.tsx](apps/web/tests/atlas-workspace.test.tsx#L92) 补齐 `"./AtlasJobDetail"` 相对导入拦截以适配上轮抽出的 `AtlasJobDetailPane.tsx`，地图工作区回归 `89/89` 全绿；[agent-guide.ts](apps/web/src/lib/agent-guide.ts) 将 `beacon.innerHTML` 拼接改为 `createElement` + `textContent`，并新增 [agent-guide.test.ts](apps/web/tests/agent-guide.test.ts) 验证非转义 payload 不会注入 DOM。
- 桌面端 IPC 与 HUD 加固：[apps/desktop/src/main/index.ts](apps/desktop/src/main/index.ts) 为 4 个 `ipcMain.handle` 补齐 `trusted(event)` 主框架来源校验、严格 URL 协议/凭据校验并将菜单与 HUD 触发统一收口为不暴露预置数据的安全提示（`isolated-qa.test.cjs` 增加拒绝非信任调用断言）；[hud-window.ts](apps/desktop/src/main/hud-window.ts) 开启 `sandbox: true` 与 `webSecurity: true`，彻底清除硬编码虚假 RCS/4.2x/FB-02 示例话术与 `innerHTML` 拼接。
- P1 资源瘦身与版权风险清理：Dock 图标 [icon-atlas.png](apps/web/src/components/desktop/assets/icon-atlas.png) 由 `1.7M` (`1254×1254`) 压缩至 `84K` (`256×256`)；清理 `apps/web/public/wallpapers/` 10 张第三方动漫图片及缩略图并从 [preset-wallpapers.ts](apps/web/src/lib/preset-wallpapers.ts) 移除 `anime` 分类，3 张 `vork_*.png` 转为 `1920px` JPEG 并压缩其余壁纸（`wallpapers/` 由 `55M` 降至 **`14M`**，`apps/web/dist` 总体积由 **`135M` 降至 `92M`**）；[DesktopShell.tsx](apps/web/src/components/desktop/DesktopShell.tsx) 新增壁纸 `onError` 回退。
- 透明化标识与 CI 门禁：[AutopilotNodeInspector.tsx](apps/web/src/components/autopilot/AutopilotNodeInspector.tsx) 新增中英双语「监控与快捷入口 / Monitor & shortcut」标识，清晰区分通用监控节点与 `#10/#11/#13/#19/#20` 交互节点；[verify-golden-flow.mjs](scripts/verify-golden-flow.mjs) 与 [ci-pages.yml](.github/workflows/ci-pages.yml) 将 `CI=true` / `BETTERME_GOLDEN_REQUIRED=1` 缺少浏览器时的静默跳过改为明确失败。
- 第九轮全仓终验（Node 24.19.0）：`pnpm lint`（0 warning）、`pnpm typecheck`（16/16）、`pnpm desktop:build`（9/9）、`pnpm test:desktop`（23/23）、`pnpm test:runtime`（10/10）、`pnpm desktop:smoke`（`rendererMounted: true`）、`pnpm test:golden`（5 步闭环 + `resume-zh-Lin Golden Flow.docx` + `spokenUtterances: 1`，`pageErrors: 0`）、`pnpm test`（隔离 PDF `1/1` + 主单测 `5,117` 通过 / `0` 失败 / `20` 条件跳过 + `test:resume-quality` `64/64`）与 `BetterMe.app` 624 资源同步（`installedHash: 5276e0d8d7204b5a3cb757ba1f009f5e9b5be427ffc4e9ce9a5080d15a1614ee`）全部通过；未自动 `git commit` 或删除父目录备份。必读附加：无。

2026-11-18 第八轮规模压测核验与超大组件持续拆解（本地 agent-os）：
- 5k/15k 规模与增量压测全绿：修正 [atlas-snapshot-sync-scale.test.ts](apps/web/tests/atlas-snapshot-sync-scale.test.ts) 以兼容分页增量 `jobs.sync-pages` / `jobs.baseline-page`，完整 `BETTER_ME_SCALE_BENCH=1 BETTER_ME_PROJECTION_BENCH=1 BETTER_ME_ENRICHMENT_BENCH=1` 6 文件 **`43/43` 通过**（15,000 岗位热查询 `0.62–1.97 ms`、`1,086×–1,814×` 加速、caller 最大事件循环延迟 `51–57 ms`、三批增量同步合计仅传 `147.6 KB`）。
- 超大工作区模块拆解：从 [AutopilotStudioWorkspace.tsx](apps/web/src/components/AutopilotStudioWorkspace.tsx)（`2,027 → 1,935` 行）抽离 [autopilot-pipeline-mappers.ts](apps/web/src/components/autopilot/autopilot-pipeline-mappers.ts) 并更新 `ui-audit-regressions.test.tsx` F21 映射断言；从 [AgentWorkspace.tsx](apps/web/src/components/AgentWorkspace.tsx)（`2,415 → 2,278` 行）抽离 [AgentEmptyPromptCards.tsx](apps/web/src/components/agent-workspace/AgentEmptyPromptCards.tsx) 与 [AgentActiveJobHeader.tsx](apps/web/src/components/agent-workspace/AgentActiveJobHeader.tsx)（完整保留 3 处 F03 IME 键盘处理器）；从 [AtlasWorkspace.tsx](apps/web/src/components/AtlasWorkspace.tsx) 抽离 [AtlasEmptyJobList.tsx](apps/web/src/components/atlas/AtlasEmptyJobList.tsx) 与 [AtlasJobDetailPane.tsx](apps/web/src/components/atlas/AtlasJobDetailPane.tsx)。

2026-11-18 第七轮主包压入 500 kB、Kernel 抽离与端到端真实对话/朗读全链路闭环（本地 agent-os）：
- 首包压入 Vite 阈值以内：[App.tsx](apps/web/src/App.tsx) 将 `AgentCompanion` 改用 `React.lazy` 惰性挂载；[vite.config.ts](apps/web/vite.config.ts) `manualChunks` 进一步分离 `vendor-yaml`、`fact-editor`（`100.23 kB`）、`desktop-shell`（`162.51 kB`）、`agent-sidebar-shell`（`121.01 kB`）与 `better-me-opportunities`（`149.91 kB`），主块 `App-*.js` 降至 **`456.69 kB`**（gzip `156.47 kB`，首次进入 500 kB 以内）、`App-*.css` 降至 **`178K`**。
- 模块继续瘦身：从 [kernel/service.ts](apps/agent-host/src/kernel/service.ts)（`1,535 → 1,495` 行）抽离 [kernel/kernel-helpers.ts](apps/agent-host/src/kernel/kernel-helpers.ts)（`205` 行纯 Store/预算/阶段与提示词构造工具）；从 `AtlasWorkspace.tsx` 抽离顶部主搜索、采集范围弹窗与连接提示组件 [AtlasPrimarySearchBar.tsx](apps/web/src/components/atlas/AtlasPrimarySearchBar.tsx)。
- 端到端闭环覆盖真实对话与自动朗读：[verify-golden-flow.mjs](scripts/verify-golden-flow.mjs) 集成隔离本地 OpenAI 兼容模拟模型服务与 `speechSynthesis` 探测，真实跑通「本机注册 → FactEditor 中文姓名编辑 → 预览实时更新与 `resume-zh-Lin Golden Flow.docx` 下载 → 系统设置保存本机模型与选定 Agent 来源 → 提交示例 JD 并开启自动朗读 → 对话回复到达并触发 1 次本机语音播报（`spokenUtterances: 1`，0 `pageErrors`）」。
- 第七轮全仓终验（Node 24.19.0）：`pnpm lint`（0 warning）、`pnpm typecheck`（16/16）、`pnpm desktop:build`、`pnpm test:desktop`（23/23）、`pnpm test:runtime`（10/10）、`pnpm desktop:smoke`（`rendererMounted: true`）、`pnpm test:golden`（5 步闭环通过）、`pnpm test`（隔离 PDF `1/1` + 574 文件主单测 `5,116` 通过 / `0` 失败 / `20` 条件跳过 + `test:resume-quality` `64/64`）与 `BetterMe.app` 644 资源同步（`installedHash: 75f2a279...`）全部通过；未自动 `git commit` 或删除父目录备份。必读附加：无。
- 第六轮零 `as any` 收口、Vite 分包、地图抽离与黄金链路进 CI（本地 agent-os）：
- 零 `as any` 收口：清理全仓生产代码最后 `21` 处 `as any`（[MapLibrePrototype.tsx](apps/web/src/components/atlas/prototypes/MapLibrePrototype.tsx) 13 处改用 `maplibre-gl` 原生 `FilterSpecification`/`ExpressionSpecification`/`GeoJSONSource["setData"]` 参数类型，[file-parsers.ts](apps/web/src/lib/file-parsers.ts)、[AtlasWorkspace.tsx](apps/web/src/components/AtlasWorkspace.tsx)/[card-badges.ts](apps/web/src/components/atlas/card-badges.ts)、[DesktopSettings.tsx](apps/web/src/components/desktop/DesktopSettings.tsx)、[resume-prefill.ts](apps/web/src/components/atlas/resume-prefill.ts)、[server.ts](apps/agent-host/src/server.ts) 与 [office-address-provider.ts](apps/job-service/src/office-address-provider.ts) 全部替换为严格窄接口，生产源码实测 `0` `as any`）。
- 黄金链路接入与精确断言：[package.json](package.json) 新增 `"test:golden": "node scripts/verify-golden-flow.mjs"`，[ci-pages.yml](.github/workflows/ci-pages.yml) 在 `pnpm build` 后接入该步；[verify-golden-flow.mjs](scripts/verify-golden-flow.mjs) 精确锁定 `FactEditor`「中文姓名」输入框，端到端校验导出 `resume-zh-Lin Golden Flow.docx`。
- 分包与地图抽离：[vite.config.ts](apps/web/vite.config.ts) 配置 `manualChunks` 拆分 `vendor-react`、`vendor-lucide`、`vendor-zod`、`template-catalogs`（`244K`）与 `better-me-core`（`247K`），`App-*.js` 进一步由 `1,076.55 kB` 降至 `961.81 kB`、`App-*.css` 由 `490K` 降至 `342K`；从 `AtlasWorkspace.tsx`（`2,312` 行）抽离 [atlas-live-harvest-notice.ts](apps/web/src/components/atlas/atlas-live-harvest-notice.ts)。
- 第六轮全仓最终门禁（Node 24.19.0）：`pnpm lint`（0 warning）、`pnpm typecheck`（16/16）、`pnpm desktop:build`、`pnpm test:desktop`（23/23）、`pnpm test:runtime`（10/10）、`pnpm desktop:smoke`（`rendererMounted: true`）、`pnpm test:golden`（`resume-zh-Lin Golden Flow.docx`，0 `pageErrors`）、`pnpm test`（隔离 PDF `1/1` + 主单测 `5,116` 通过 / `0` 失败 / `20` 条件跳过 + `test:resume-quality` `64/64`）与 `BetterMe.app` 629 资源同步（`installedHash: 1a3fa296...`，保留最近 2 份 `.unified-agent-app-*` 备份）全部通过；未自动 `git commit` 或删除父目录历史备份。必读附加：无。
- 第五轮后端搜索拆解、地图筛选抽离、主包瘦身、每会话自动朗读与端到端黄金链路验收（本地 agent-os）：
- 搜索核心拆解：`apps/web/server/jd-live-batch-search.ts`（`2,151` → `396` 行）按单一职责拆出 [jd-live-search-cards.ts](apps/web/server/jd-live-search-cards.ts)（`1,095` 行，卡片规范化、分页判定与预算边界）与 [jd-live-cdp-capture.ts](apps/web/server/jd-live-cdp-capture.ts)（`731` 行，原生 CDP 抓取执行器），通过主入口保持对外导出兼容（`jd-live-*` 74/74 通过、`noUncheckedIndexedAccess` 与 0-warning lint 通过）。
- 地图模块化与首包按需拆包：从 `AtlasWorkspace.tsx`（`2,521` → `2,351` 行）抽出 [AtlasQuickFilters.tsx](apps/web/src/components/atlas/AtlasQuickFilters.tsx) 与 [AtlasSettingsModalBody.tsx](apps/web/src/components/atlas/AtlasSettingsModalBody.tsx)；将 `ResumePreview.tsx` 的 `docx-export` 改为点击导出时动态加载，并在 `App.tsx` 将 `ImportSourceReview` 与 `ResumeDesignPanel` 切回 `React.lazy`（`App-*.js` `1,076.55 kB` / gzip `348.67 kB`，`ResumeDesignPanel`/`docx-export`/`ImportSourceReview` 独立分包）。
- 可选每会话自动朗读开关：[AgentSpeechControl.tsx](apps/web/src/components/AgentSpeechControl.tsx) 新增纯内存 `useSessionAutoSpeech` 与 `AgentAutoSpeechToggle` 并接入 `AgentCompanion.tsx` 与 `AgentWorkspace.tsx`（默认关闭、开启时记录已有消息快照绝不回放历史、仅自动本机朗读新到达且通过 `canReadReply` 核验的完整助手回复、失活/关闭/切换会话立即停止并复位）；补充 [session-auto-speech.test.tsx](apps/web/tests/session-auto-speech.test.tsx)。
- 端到端黄金链路门禁：新增隔离环境 Playwright 脚本 [verify-golden-flow.mjs](scripts/verify-golden-flow.mjs)（自启临时 `agent-host` + 静态构建代理），自动化验证本机账号注册 → FactEditor 编辑与预览同步 → DOCX 真实文件下载 → AI 顾问提交示例 JD 与自动朗读开关切换（0 `pageErrors`）。
- 全仓复验（Node 24.19.0）：`pnpm lint`（0 warning）、`pnpm typecheck`（16/16）、`pnpm desktop:build`、`pnpm test:desktop`（23/23）、`pnpm test:runtime`（10/10）、`pnpm desktop:smoke`（exit 0，`rendererMounted: true`）、`verify-golden-flow.mjs`（`status: passed`）、`pnpm test`（隔离 PDF `1/1` + 574 文件主单测 `5,116` 通过 / `0` 失败 / `20` 条件跳过 + `test:resume-quality` `64/64`）、`BetterMe.app` 639 资源同步（`installedHash: 03520a51...`）、`pnpm memory:check` 与 `git diff --check` 全部通过；未自动 `git commit` 或删除父目录历史备份。必读附加：无。

2026-11-18 第四轮首屏 CSS 瘦身、桌面桥强类型、F21 收口与深度模块化（本地 agent-os）：
- 桌面桥全局类型 & F21 双语完善：`apps/web/src/vite-env.d.ts` 新增 `DesktopBridgeApi` 与 `Window.desktopApi` 全局声明，清除 `AutopilotStudioWorkspace.tsx`、`DesktopShell.tsx`、`IdentityGate.tsx`、`ResumePreview.tsx` 的强转；[AgentApplyModal.tsx](apps/web/src/components/agent-workspace/AgentApplyModal.tsx) 三步提示与 [autopilot-nodes.ts](apps/web/src/components/autopilot/autopilot-nodes.ts) `localizeStudioNode` 完成英文切换。
- 首屏 CSS 瘦身与持续拆解：将 16 个简历纸张与模板 CSS 从 `main.tsx` 登录前入口移入登录后按需加载的 `App.tsx`，登录前 `index-*.css` 由 `516K` 降至 `331K`（-36%）；进一步拆出 `BlueprintMicroChamber.tsx`、`CyberJobCard3D.tsx` 与 `AgentFitAnalyticsHeader.tsx`，将 `AutopilotStudioWorkspace.tsx` 降至 `2,027` 行、`AgentWorkspace.tsx` 降至 `2,413` 行。
- 全仓复验（Node 24.19.0）：`pnpm lint`（0 warning）、`pnpm typecheck`（16/16）、`pnpm desktop:build`、`pnpm test:desktop`（23/23）、`pnpm test:runtime`（10/10）、`pnpm desktop:smoke`（`rendererMounted: true`）、`pnpm test`（隔离 PDF `1/1` + 主单测 `5,115` 通过 / `20` 跳过 + `test:resume-quality` `64/64`）与 `BetterMe.app` 634 资源同步（`caf4dbfe...`）全部通过；未自动 git commit。必读附加：无。

2026-11-18 第三轮持久计量、严格索引与前后端模块化治理（本地 agent-os）：
- `ModelUsageMeter` 持久化与跨日滚动：`apps/agent-host/src/tasks/usage-meter.ts` 与 `apps/agent-host/src/server.ts` 支持 per-owner `owners/<id>/usage-metrics.json`（`0o600` 私有校验、`150ms` 防抖落盘、`drain()` 关闭前 `flush()`，并在本地跨日时自动重置）；新增持久化与跨日重置单测（`usage-meter.test.ts` 3/3）。
- `apps/web/tsconfig.node.json` 开启 `"noUncheckedIndexedAccess": true`：修复 `jd-native-edge.ts`、`jd-native-liepin-browser.ts`、`jd-managed-browser-proxy.ts`、`jd-native-boss-expand.ts`、`jd-boss-expand.ts` 与 `jd-cdp-dom-snapshot.ts` 全部越界索引检查（JD 全量测试 1,053 通过 / 1 跳过）。
- 前端超大工作区拆解：`AutopilotStudioWorkspace.tsx`（3,341 → 2,669 行）抽出 `autopilot/AutopilotAgentSprites.tsx` 与 `autopilot/autopilot-nodes.ts`；`AgentWorkspace.tsx`（3,497 → 2,651 行）抽出 `agent-workspace/AgentReplyActionsCard.tsx`、`AgentJdDetailsView.tsx`、`AgentProposalListSection.tsx`、`AgentApplyModal.tsx`，保持 `ui-audit-regressions` / `agent-workspace` / `agent-sidebar` 回归测试完全通过。
- 最新全量复验（Node 24.19.0）：`pnpm lint`（0 warning）、`pnpm typecheck`（16/16）、`pnpm desktop:build`、`pnpm test:desktop`（23/23）、`pnpm test:runtime`（10/10）、`pnpm desktop:smoke`（`rendererMounted: true`）、`pnpm test`（隔离 PDF `1/1` + 主单测 `5,115` 通过 / `20` 跳过 + `test:resume-quality` `64/64`）及 `BetterMe.app` 634 资源同步通过；未运行 git 提交，保留既有未提交工作树修改与 `coding-engine.ts` 严格协议版本白名单。必读附加：无。

2026-11-18 第二轮架构补齐、打包对齐与性能优化（本地 agent-os）：
- 跨平台路径：`apps/web/server/job-atlas-paths.ts` 统一 `darwin`/`win32`/`linux`/`BETTERME_JOB_DATA_DIR` 路径解析，替换 `nearby-companies.ts`、`company-intelligence.ts`、`atlas-dev-index.ts` 中硬编码的 macOS `Library/Application Support` 路径。
- 桌面打包端能力与体验对齐：`apps/web/server/runtime-gateway.ts`、`apps/web/server/jd-desktop-bridge.ts`、`apps/desktop/scripts/build-runtime.mjs` 与 `apps/desktop/src/runtime/server.ts` 在 `mode === "desktop"` 下完整接入 `/api/network/*` 代理与定位中间件和 `/api/jd/*`（`jd-middleware.mjs`）提取/会话中间件，Docker 模式仍严格保持 `501`；`apps/desktop` 默认落地页由 `/?workspace=autopilot` 调整为 `/?workspace=resume`，并新增 `desktop:export-pdf`（`webContents.printToPDF` 直接导出 A4 PDF 文件）与 `ResumePreview.tsx` 桌面端一键保存。
- `App.tsx` 代码分割与履历盘点恢复：恢复 `CareerInventory` 主入口（工具栏按钮、导入后邀请提示、`ResumeWritingCopilot` 会话控制与对账），并将 `AgentWorkspace`、`OpportunityWorkspace`、`ResourceLibrary`、`AutopilotStudioWorkspace`、`VersionHistoryPanel`、`AiConfigModal`、`JdMatchModal`、`JdMatchDrawer` 切回 `React.lazy` + `<Suspense>`；`docx-export.ts` 支持本地安全 `data:image/*` 头像内嵌并保持远端 URL 阻断与单栏无表格语义。
- Autopilot 真实内核遥测与超大组件拆解：`apps/web/src/components/autopilot/autopilot-telemetry.ts` 与 `AutopilotNodeInspector.tsx` 接入真实 `AgentTaskKernel` 任务队列与 `/api/v1/agent/usage` 灵动岛统计，替换原静态 JSON 占位面板；提取 `atlas/atlas-filter-presets.ts` 与 `atlas/prototypes/maplibre-styles.ts`。
- 统一后端计量、卸载泄漏修复与同步脚本轮转：`apps/agent-host/src/tasks/metered-adapters.ts` 与 `server.ts` 将 `CapabilityService`、`CodingTaskService`、`LearningPaths`（`TrainingKits`/`pdf2zh`）与 `CareerStudio` 本地 Ollama 调用统一纳入 `ModelUsageMeter`；`VorkStudioCard.tsx`/`vork-client.ts` 增加 `AbortController` 卸载取消，清理 `desktop-shell.test.tsx` 异步泄漏；`scripts/sync-local-desktop-dist.mjs` 自动保留最近 2 个 `.unified-agent-app-*` 回滚备份。

2026-11-18 安全加固、I/O 优化与桌面能力对齐（本地 agent-os）：
- `apps/agent-host/src/server.ts` + `vork/service.ts` + `vork-client.ts` + `VorkStudioCard.tsx`：将 `/api/v1/agent/vork/*` 移入 `principal` + `X-BetterMe-Owner` 鉴权之后，HTTP 路由禁止透传 `sceneJson`，改为串行渲染队列与每请求私有临时目录（`0o700`）并在 `finally` 清理；前端使用 `ownedFetch` + 动态运行时令牌，移除硬编码 `/Users/feng/.local/bin/vork` 与 `Apple M1 Pro` 假回退；`makeOwner` 改为按需懒初始化 `runManager`。
- `apps/agent-host/src/capabilities/sandbox.ts`：QuickJS 沙箱 `BOOTSTRAP` 改用预捕获内建引用 + 间接 `eval` + `Function.prototype.toString` 源码核对，防止表达式逃逸与 `JSON.stringify` 劫持。
- `apps/agent-host/src/identity/service.ts` & `builtin-idp.ts`：`IdentityService` 增加基于 `lstat` 元数据的内存缓存并节流 `lastUsedAt` 落盘（10s），消除每请求多次全量 `fsync` 重写，同时将 `users`/`sessions`/`bindings` 上限放宽至 10000；`builtin-idp.ts` 使用原子串行写队列，并仅在 `BETTERME_DEV_AUTO_OIDC=1` 时开放 `auto_subject`。
- `apps/agent-host/src/kernel/service.ts`：`AgentTaskKernel` 新增 `rootIndex` 并在 `rootState()` 中复用 `storeCache`，消除心跳/查询时对无关任务文件的 `readPrivateJson` 重复读取。
- `apps/web/server/runtime-gateway.ts` & `opportunity-sources.ts`：桌面打包网关（`mode === "desktop"`）接入官方 ATS `/api/opportunities/source` 端点，补齐与 Vite dev 的非浏览器来源拉取能力对齐。
- 验证：全仓 `pnpm lint`（0 warning）、`pnpm typecheck`（16/16）、`pnpm desktop:build`（9/9）、`pnpm test:desktop`（23/23）、`pnpm test:runtime`（10/10）、`pnpm desktop:smoke`（`rendererMounted: true`）、安全/身份/内核/沙箱/来源专项测试（55/55 + 前轮 206/206）与 `git diff --check` 全部通过；598 个 `BetterMe.app` 资源已同步（备份 `.unified-agent-app-MFoyU4`），未重启既有运行中服务或清理根目录历史副本。下一步按需运行完整 `pnpm test` 并整理提交当前工作树改动。必读附加：无。

2026-11-17 模型配置与使用提示（本地 agent-os，独立于下方已发布版本）：配置窗口已区分保存连接、选择 Agent 来源和运行生成测试；授权前可看到原模型与待测模型冲突，并直接保存或只查列表。旁批、共享额度和来源设置给出实际入口。隔离 Web / Electron 验证提示进入可视区、教程轮廓不穿透、草稿可恢复；没有调用真实云模型或操作正式任务。边界：不改旧任务绑定、权限或预算；未重启当前 Host，旧服务使用兼容提示。下一步仅在本人保存草稿、结束当前运行后加载新版 Host；不自动改选或重试。必读附加：无。

2026-11-17 已完成本人“推送，发布，更新readme”：现有agent-os的工坊/README已推送，v1.2.0标签精确指向97997ac，正式Release于22:27:31发布。标签Actions 44098811836全发布门成功，六包/归档＋四SHA清单均已上传；本机下载四清单并与GitHub全部摘要核对。完整本机测试、Windows修正/原生验收与598资源可回退同步见回执。当前无发布阻塞；收尾出现另一批并行源码修改，未带入标签/回执，不自动续做。下一步由本人按平台下载并准备本机模型；不自动安装、重启、改main或私人资料。必读附加：docs/releases/v1.2.0.md、docs/reports/training-workshop-release-2026-11-17.md。

2026-11-17 学习提升已接入「按需训练工坊」：用户授权诊断、选方向再构建；真实本机模型可生成练习画布或在 QuickJS 编写计算程序。已用隔离账号跑通 Web/原生 Electron 保留、重开、换题和服务重启；无云调用、未改私人记录。卡点/边界：无实时语音，不认证专业能力或长期成效。下一步：本人可在「学习提升」输入一个具体困难试用；不主动扩权或重启既有服务。此条必读附加：`docs/reports/personal-training-workshop-2026-11-17.md`。

2026-11-15 本人要求“启动起来”后，已正常启动相邻 BetterMe.app，并通过桌面可访问性界面实际确认“欢迎回来”登录页和账号/第三方登录控件可见，不是仅有进程或首页200。复用原Web(::1:5173)、Host(5179)、岗位(5178)、OIDC(18000)及Ollama(11434)；桌面启动器另在127.0.0.1:5173启动其配套Web，未关闭原进程。两个Web→Host、带授权的Host/岗位健康、OIDC discovery、Ollama版本、主入口和App模块均200。未登录/授权模型、读取业务记录、重置账号或重启原服务；登录后主工作区仍需本人进入，不把登录页当完整业务验收。本次启动无新增必读附加。

2026-11-15 本人要求“合并，远端为准”：现有 `agent-os` 从 `95256e2` 快进到 `39d4174`，20 个远端提交已合入，HEAD 与 origin/agent-os 一致。5 个冲突文件（本文件、decisionLog、App、AutopilotStudioWorkspace、CareerTaskPanel）完整采用远端；依赖旧本地接口的 UnifiedCareerTaskSurface 及 career-task-panel 测试同样采用远端。其余无冲突本地改动与新增文件保持未提交。原 56 个已跟踪改动和 60 个新增文件完整保留在 stash `86b0f021e1bbe1bd79ef88e6f434219db3d85181`，逐字节备份说明见 `/Users/feng/Documents/Private/简历/简历Agent/.remote-sync-backup-20261115-Bu8n9q/README.md`。下方被替换的本地 UI 功能历史记录不代表这些入口仍在当前 App 中接通。

本次类型检查16/16、双端构建9/9、桌面模块23/23、全仓lint零warning和diff检查通过；定向回归133项为131通过/2失败，均为远端 Dock 默认透明度/预设文案改动后旧断言未同步，相关生产文件与测试相对HEAD无diff，不改远端行为来迁就旧测试，未跑完整pnpm test。596个安装资源已同步并核对hash，旧dist保留在 `/Users/feng/Documents/Private/简历/简历Agent/.unified-agent-app-dK85CC/previous-dist`；没有重启正式服务、操作用户窗口、调用真实模型或改账号/个人数据。

2026-11-15 机会卡片尺寸微调（最新，以本段为准）：仅针对职业机会 3D 卡片正面收紧桌面端尺寸，将卡片最小高度从330px降至250px，正面取消305px最小高度并改为16px紧凑内边距，标题/状态区/翻面按钮间距同步收紧；620px以下保留原有365px移动端高度与可读性。未改组件结构、文案、数据或其他页面。

验证：Web typecheck、Web lint、双端构建9/9、桌面测试22/22、git diff --check通过。机会/UI定向回归当前基线有2项既有失败（F17导航控件缺失、F21英文文案断言不匹配），与本次CSS无关。5173预览已启动并能取得登录入口，但未进入需要登录的岗位卡页面，未声称真实卡片截图视觉通过。

仍未全部关闭：F21的Autopilot演示岗位示例/节点原文、F17深层任务浏览器流程、其他历史样式、全站200%与macOS实机。下一步沿agent-os直接处理明确UI缺项，不新建分支。必读附加：apps/web/src/components/opportunities.css。

2026-11-14 UI 审计续修（最新，以本段为准）：继续关闭 F21/F23 可独立缺项。恢复提示/只读档案、Agent 备份、旧根账关联、原始输出阅读、帮助首页、外部模型手工交接、共享根额度及登录方式错误现已双语；恢复只读会话去除内联历史色值，接入共享 surface/border/control tokens。未读取私人资料、启动模型、恢复授权或采用内容。

验证：新增英语宿主流程回归与既有 UI/账本/侧栏/身份相关测试累计通过（最新身份+UI 23/23，账本+UI 25/25，侧栏+UI 35/35，原文阅读+UI 20/20）；Web 类型、全仓 lint 零 warning、双端构建9/9、桌面22/22及 diff 检查通过。浏览器全新 WebGPU 会话在1097×826深色下成功取得中英文登录页和英文截图；截图暴露登录方式失败回执仍为中文后已修复，但刷新后的同会话再次变为空页，故没有把该最后一处改动声称为浏览器视觉通过。

仍未全部关闭：F21 的 ProjectUnderstandingPanel、AgentReaderTools/NativeToolConnections、Autopilot 深层演示及其他历史原文；F23 其他历史样式；F17登录后深层任务、全站200%与macOS实机。下一步继续优先小而可测的宿主原文，再处理大面板；浏览器空页或实机卡点按本人要求先跳过，不阻塞其他修复。5173预览继续暴露。必读附加：本轮修改组件及 apps/web/tests/ui-audit-regressions.test.tsx。以下历史停点不覆盖本段。

2026-11-14 UI 审计续修：针对5173登录预览持续占住浏览器主线程，已把装饰性 cobe 地球改为渐进增强：空闲时动态导入、30fps上限、降低采样，并在减少动态效果、节省流量、自动化、软件GPU或无法确认硬件渲染器时使用静态地球；登录、身份和私人工作区逻辑不变。职业任务与本地编码实验台上一轮双语、共享令牌及权限边界保持。

验证：身份门4/4（新增静态地球降级断言）、Web类型、全仓lint零warning、双端构建9/9、桌面22/22、diff检查通过。浏览器新会话可取得页面标题，但在媒体模拟时仍发生CDP主线程超时；随后进一步收紧“无法确认硬件渲染器即降级”，因本轮浏览器连续失败上限未再导航，不能声称真实登录页已视觉通过。

仍未全部关闭：F21主应用其他历史流程、Autopilot深层说明及部分宿主原文国际化，F23其他历史模块迁移；F17深层子任务浏览器验收、全站200%与macOS BetterMe.app实机。下一步从全新浏览器运行时复核静态降级后的登录页，再继续逐模块关闭缺项；不恢复旧R1–R8、不改私人资料或调用收费模型。必读附加：聊天附件 BetterMe UI 审计与修复进度；apps/web/src/components/LoginGlobe.tsx、apps/web/tests/identity-gate.test.tsx、ui-audit-regressions.test.tsx，独立夹具 tests/ui-lab/ui-audit.config.ts。以下为历史停点，不覆盖本段结果。

2026-11-14 全站 UI 审计修复（本轮最新）：按 F01–F23 修复真实岗位混入演示数据、规则伪称 AI、IME、原生导入弹窗、灵动岛计时/焦点/未知用量、卡面 inert、模板回退、要点撤销、资料搜索与设置键盘；渐进布局及共享样式已接入。最终 UI 定向56/56、地图定向4/4、桌面22/22、类型/lint/diff、双端构建9/9通过。地图完整大套件首次120秒截止中断，不能以定向通过冒充全绿。

本轮卡点：浏览器导入夹具仍仅 Vite 连接后空白（模块HTTP200不证明加载成功），完整登录态/200%缩放及macOS BetterMe.app未验；Linux不能刷新Mac安装包。本轮剩余：F17全部导航整合、F21全站英语、F23历史样式迁移仍部分完成，不能声称23项全部关闭。下一步沿agent-os继续这些明确剩余项与完整视觉验收，不自动执行旧成长/模型任务。未写私人资料或调用收费模型。必读附加：无；原审查与逐项修复快照在聊天附件 BetterMe UI 审计报告，永久回归在 apps/web/tests/ui-audit-regressions.test.tsx。

2026-11-14 灵动岛 UI 细节优化：将中间灵动岛升级为与左右菜单胶囊统一的深烟色毛玻璃材质（`backdrop-filter: blur(28px) saturate(1.55)`、顶部镜面高光与暗边轮廓）；展开态重构为平衡顶栏 + 两张内嵌玻璃卡片（「服务与引擎」彩色状态胶囊、「今日 Token 消耗」总量数字 + 输入/输出双色比例条 + 各模型类型标签与占比条），支持中英文切换、面板外点击收起、减少动态效果偏好，并修正首次加载误弹异常横幅与 Esc 收起残留提示。`desktop-shell.test.tsx` 31/31、Web 类型检查、零 warning lint、双端构建 9/9、桌面测试 22/22 均通过；847×826 真实 CSS 夹具已核对空闲/运行中/展开三态截图。卡点不变：完整登录页动态模块加载在自动化浏览器中仍受阻，运行中的 Agent Host 需重启一次以暴露 `/api/v1/agent/usage`，Linux 无法实测 macOS `BetterMe.app`。本轮必读附加：无。

2026-11-14 顶部灵动岛与服务状态：Host 在统一任务模型派送缝 `tasks/runtime.ts` 加每账号内存 `ModelUsageMeter`（`tasks/usage-meter.ts`），只读 `GET /api/v1/agent/usage`；直连模型 token 取自 provider usage_metadata，ChatGPT账号/本机CLI 只计调用并标 `metered:false`，不估算；按本地日期重置，Host 重启清零（`since` 标明）。Web `DynamicIsland`+`StatusDots`（SWR 30–60s，运行中3s）：代理=网络设置/探测，引擎=Agent Host健康+runtimes+vork，模型=今日真实调用成败（不发付费探测）。宿主类型/lint、计量2/2、Host runtime/task 182/182、桌面壳31/31、双端构建9/9、桌面22/22通过；847px 展开态CSS夹具截图已核对。未验：运行中的 Host 需重启才有新接口；真实登录页及macOS app未实测。继续沿agent-os。本轮必读附加：无。

2026-11-14 菜单栏截图细化：本人再次强调参考整张截图最顶部的系统菜单。现按左右两块28px圆角玻璃胶囊实现，中间/整条header完全透明，保持34px总高度；仅DesktopShell菜单内容增加左右包裹，desktop.css改为约22.5%薄色层、6px默认模糊、暗轮廓/内高光，保留浅色壁纸白字对比及减少透明度降级。菜单结构回归、桌面构建、桌面测试均通过。1097×826/390×844真实CSS隔离夹具截图已核对分组/透底/无溢出；夹具不等于登录应用验收，浏览器缺中文字形，完整应用动态模块导入仍失败。Linux无法刷新/实测macOS BetterMe.app。下一步只需正常预览里确认真实菜单观感；继续沿agent-os，不新建分支。本轮必读附加：无。下文上一版整条磨砂方案已被本次替代。

2026-11-14 菜单栏玻璃样式：按本人截图仅调整 `desktop.css` 中 `.os-menubar-system > .os-menubar`，改为深色半透明底、背景模糊、细高光边缘，保持白字对比度及现有尺寸/交互，下拉菜单与其他区域不变。此前预览修复已合并到 `agent-os`，临时分支已删除；本人要求后续直接在 `agent-os` 修改，不新建分支。本轮菜单栏回归、`pnpm desktop:build`、`pnpm test:desktop` 与 diff 检查通过。当前卡点：自动化浏览器主页面空白，隔离导入真实菜单栏组件也报动态模块加载失败，不能声称视觉已通过；Linux 无法刷新或实测 macOS BetterMe.app。下一步：在正常登录的预览里核对菜单栏玻璃效果，不扩展其他功能。本轮必读附加：无。以下历史停点保留。

2026-11-14 v0 拉取启动复核：远端 `agent-os` 为 `95256e2`，锁定依赖同步与前置五包构建通过；仅在独立 `v0/preview-startup-host` 分支给 Vite 增加当前预览域名 `3-web.v0.build`，没有业务变更。Web 5173 已启动，独立浏览器会话登录页正常且无 JS 错误，预览 Host 请求为 200；原验证会话重载曾空白，不以该会话证明通过。双端构建 9/9、桌面测试 22/22 通过；Linux 无法刷新或实测 macOS BetterMe.app。本次只跑项目，不恢复历史自动目标；后续使用预览正常登录，登录后流程未验。无新增必读附加，以下原产品停点保留。

2026-11-14 PDF 云翻译从现有 agent-os 的干净基线独立整理：包含所需资料导入、本机排版、显式 DeepSeek 通道及双端验证。不包含同时进行的其他界面或写作实验。产品质量仍是同一合成样本的 2B 对照被拒绝、实际云端调用为 0。详见 `docs/reports/learning-translation-cloud-2026-11-14.md`。

2026-11-13 本人新授权的 Windows CI 排查与 Agent 本机朗读已落地：伴侣/岗位工作区共用显式点播、仅系统本机音色、停止与重开不自播。四种模拟模型在 Web/实际 Electron 两入口共 16 组原生启停及进程恢复通过，0 真实模型/个人资料变更；专用验收窗口与服务已关闭，原服务和窗口保持。唯一实现、证据与最终构建回执为 `docs/reports/local-speech-windows-ci-2026-11-13.md`。

本人已授权沿现有 `agent-os` 正常推送本片及逐轮CI修正，未新建分支或强推。第八轮 `f65b31e` / Actions `43462234239` 的Windows桌面及其他平台成功；普通4,883通过/1个采集器安全夹具失败/20原有跳过（共4,904），前轮UI已过，独立62项因前段失败未执行。真实Git捕获增加3.1秒慢准备后，本机复现预期1次模型却为0；仅正向合成policy由3秒设为30秒，新增200ms准备超时仍0模型/保留尝试/不重试，以及有效JSON模拟泄密拒绝，完整采集器15/15通过并加入前置门。原CI无entry错误码，新断言附实际错误码以区分原因，不伪称捕获了原超时码。完整门、Windows Node24.21.0、生产预算/权限不变。最后提交及两个Windows最终结论从当前分支同SHA的Actions核对，完整复验/资源回退与逐轮失败只看本片报告；个人SSOT、冻结Gold/旧分数/hash不改。

前片第一条合成成长闭环与其授权发布已完成，唯一权威仍是 `docs/reports/personal-growth-first-loop-2026-11-13.md`；固定 4/4 不代表独立掌握认证。本片不自动接入其他引擎或恢复此前暂停的 R1–R8，不创建 Release、接管正式服务或修改个人三份 SSOT。

前序 Studio 缓存恢复、分组发布和旧全目标的停点保持在下方条件指针；早期 PID/资源数量属于历史快照。个人候选与两项事实仍待本人核对，三份个人 SSOT 不创建替代事实。

## 卡点

- 本轮仅本机合成回归及双端构建通过；真实模型、实际运行 Host/安装版、持久数据升级与回退仍待独立验收，已有本地未提交改动保留。

- 项目理解真实任务在 30/30 工具额度处暂停，取证已保存且新机制支持旧部分检查点；尚未由本人授权扩额/恢复或确认新 Host 进程。真实 HTTP 和桌面 QA 受本机监听限制，安装版尚未同步。

- 本机现有 5179 Agent Host 仍需加载新内核；真实模型用量和提炼质量待新一轮本人授权验证。桌面成品打包阶段依赖仓库 EPERM，安装版尚未同步。

- 本次 Codex 旧调用缺少已保留的 token 回执；不能恢复历史数据。本机浏览器控制连接超时，尚无本轮真实页面视觉验收。

- Cesium 本轮仅以合成岗位及获准的本地测试 3D Tiles 验证，真实城市实景覆盖、线上道路服务成功与真实 GPU 帧率尚未实测。现有开发服务仍运行，代码已推送，等待新提交的 CI 结果。

- 本轮v1.2.0正式发布无阻塞；第三方模型依赖、签名和实时语音边界见本版说明。收尾新出现的并行未提交修改保持，不代表本次发布源码，也不自动提交或修复。

- 本次启动无阻塞，桌面停在正常登录页；后续由本人登录。未代填账号或触发第三方授权，先前各功能的待验门保持。

- 本次代码同步无未解决冲突；Dock 两条旧测试仍失败（默认值0.85→0.28、65%预设文案已变），不声称全仓全绿。原合成成长、云端文本、翻译等其他未验门不因合并而关闭。

- 当前UI续修：成长深层双语已补齐，其他全站英语及历史样式仍有剩余；深层任务、真实登录态、原生全站200%及macOS实机未完整验收。5173入口已分离登录后加载，但本轮浏览器CDP连续超时，白屏是否解决未知；不要再把HTTP200当通过。F04键盘/F22长列表已有前轮隔离真实组件证据。以下为历史其他目标卡点，不自动续跑。
- 本机语音与历次Windows桌面打包/成品启动已过；本阶段只有最后推送SHA对应Windows普通及桌面均最终成功才交接。最终机器结论查看该SHA的Actions，不从旧作业/本机结果推定；实际Windows/Edge音色另验。语音输入/云端语音、OXR、PDF翻译、DeepTutor真实引擎、真实资料/语义评分/隔时独立复测未实现；成长样例4/4不是掌握或生产经验认证。
- 本机完整重跑及各轮失败分母保留在本片报告；不把定向通过拼接为完整全绿，也不将macOS的规范路径不变量先红当作Windows原生崩溃已在本机复现。
- 发布验收不等于产品全目标完成：回放/harvester/隐私模型步骤/Coding Sandbox 仍有待迁，新类型 BM25/offset、其他运行时失权后的全文、多根/授权版本变化及总审计未完。采集器旧模型步骤当前安全失败，不声称已迁完。
- 源审已定位复制职责、项目遗漏、目的当成果风险；本轮未声称已修复选材或模型写作。原Gold/分数/候选不改，操作者判读不是外部人工认证。
- 有限周期报告已实际2/2，但0新推理、仍同一权重，不可排名。第二模型须本人选择原已授权BetterMe账号正常tasks跑公开五例，或给隔离评测身份另行官方授权；不借登录、不默认cloud。

## 下一步

- 继续主内核拆分：有界四类已完成；下一片迁出自由对话/经历精炼执行及项目背景复核，Inventory 保留单次不重试，之后普通简历与项目理解。根并发、长回执增长及真实模型/升级回退另验。

- 无运行任务时按原启动方式加载新 Host；原项目根账 30 已用、9 文件版本，若仍不变且仅一次总结与确认，工具新总上限至少 48（不含专项原句校验/修正），本人显式确认后刷新并点仅整理已有证据，不新建任务。后续真模型验收及全任务预算策略扩展。

- 无待执行任务时重启 Agent Host，刷新简历页，提交一轮合成或本人授权项目补充，观测实际文件回执、上下文计数、候选差异及 token；待授权环境打包更新桌面安装版。

- 简历 Agent 重新启动后，由本人进行一轮项目理解或自由对话，检查顶部用量与详情中的输入、输出及调用次数；同时使用实际侧栏检查窄窗、滚动及固定输入区。

本人打开岗位地图并切换三维地球，可在数据与画质中选择道路底图或明确批准自有实景数据。按实际体验反馈决定下一阶段；本轮已按本人授权推送。

本轮工坊推送/README/正式Release已完成；本人可从GitHub v1.2.0选择系统与架构并核对SHA清单。本机模型另行准备，保留输入后再自行决定更新；不自动恢复旧任务、接管并行工作或重启现有服务。

本次桌面已启动，无需重复创建服务。本人可直接在桌面窗口登录，或使用http://localhost:5173/；不自动恢复旧任务或调用模型。

本次拉取/合并已结束。需要加载新桌面资源时由本人保存输入后正常重开；不自动重启现有Host或恢复旧任务。恢复旧本地冲突功能需先从备份隔离审阅，不直接pop旧stash覆盖本次远端版本；不自动提交、推送或创建Release。

当前优先仅续UI审计剩余：按模块关闭F21语言与F23样式；补深层任务及真实登录态验收。保持agent-os直接修改与正常推送，不触发旧自动目标。下文历史Windows任务不是本轮自动待办。

本片按本人授权限定文件提交推送，跟到最后SHA的Windows两作业最终通过；两项成功即结束本片，不自动启动新功能或原目标。失败依日志先定位再修复，不取消安全校验或以跳过失败换绿灯。实际Windows系统音色与CI打包/合成测试分开验收。其他真实资料/外部能力接入链需另行确认共享与依赖许可；不恢复原R1–R8、导入个人资料或调用收费模型。体验语音只需在成功回复旁明确点“本机朗读”，无需改文本模型配置。

## 必读附加

- 继续内核领域执行器：`docs/reports/agent-bounded-executors-2026-11-23.md`；接口背景见 `agent-domain-executors-2026-11-23.md`，预算不变量见 `agent-multiround-closing-2026-11-23.md`。

- 继续三个 Agent 模块的开发与验收，读 `docs/reports/agent-runtime-knowledge-evaluation-2026-11-20.md`。

- **继续本次远端优先合并或恢复本地改动**：`/Users/feng/Documents/Private/简历/简历Agent/.remote-sync-backup-20261115-Bu8n9q/README.md`（原始stash、文件hash、冲突取舍、测试和安装资源回退）。

- **继续成长闭环/本轮资源回退/复验**：`docs/reports/personal-growth-first-loop-2026-11-13.md`。
- **继续本机语音/Windows CI/最新安装资源与回退**：`docs/reports/local-speech-windows-ci-2026-11-13.md`；远端 Windows 最终结论必须重新实查 Actions。
- **前序发布或 Studio 缓存恢复**：`docs/reports/agent-os-workspace-publish-2026-11-13.md`；相应进度见 `progress.md` 2026-11-13 记录。
- **原阶段闭环/目标停止**：`docs/reports/committee-retirement-2026-11-12.md`；生产 caller 前情按需读 `committee-caller-adoption-2026-11-12.md`。
- **继续质量改进**：`docs/reports/task-candidate-current-work-source-review-2026-11-12.md`、`evals/resume-quality/README.md`；原v7/旧v6证据按报告链接按需读。
- **继续第二模型/周期**：`docs/reports/resume-campaign-comparison-2026-11-12.md`，有限重算不等于新模型试验。
- **完成总目标前**：`docs/reports/unified-agent-expansion-2026-11-11.md`（R1–R8）；涉及旧根接手读`task-scope-association-2026-11-12.md`。
- **涉及本人简历/原生授权才读**：`docs/reports/native-codex-context-integrity-2026-11-11.md`。历史停点保留`archive/activeContext-history-20261112-pre-studio-review.md`，其“当前资源/下一步”均属当时快照。
