# BetterMe V9.4.1–V9.7 求职主流程验收

2026-12-11 · macOS / M1 Pro / 16 GB · 本机 Ollama `gemma4:e2b-it-qat` · 流程迭代编号与桌面应用版本分别记录。

## 本轮实际走查

使用独立账号、临时 SQLite、真实 Agent Host、桌面网关和 Chrome。候选人、公司、JD、回答与投递结果均为合成资料。通过界面实际点击、保存、下载、回读 Word、断网记题、重开、核对首答、练习和独立复测。投递动作是在本地登记模拟结果。招聘平台接口、真实候选人和云模型均未参与。[V9.4 基线与评价口径](betterme-v94-gemma-journey-review-2026-12-11.md)

| 路径 | 首卡可审 | 全部可审 | 本人动作 |
|---|---:|---:|---|
| V9.4 英文 B | 217.51 秒 | 217.51 秒 | 16 次至审阅，28 次至下载，含双句被拒后的恢复 |
| 本轮英文，短核验窗口优化前 | 19.92 秒 | 39.75 秒 | 10 次至首卡，17 次至下载 |
| 本轮英文，窗口优化后 | 14.29 秒 | 18.79 秒 | 10 次至首卡，17 次至下载，18 次至选为投递材料 |
| 最终交付构建，英文 | 13.27 秒 | 21.90 秒 | 10 次至首卡，17 次至下载，成功完成换题复测 |
| 本轮中文底稿切英文，手改两句 | 19.97 秒 | 26.39 秒 | 10 次至首卡，23 次至下载，包含逐句确认 |

从授权启动到选材可操作，加上从确认到审阅可操作，排除人工回答停留时间。一次填写、选择、勾选或点击各计一次。英文路径批准 4 条，主动移除仓储经历，未复现旧版的操作错误。中文路径额外切换语言并手改两句。输入、操作和机器并发负载存在差异，单次实测不能用于承诺 P95。另有一次优化前中文任务耗时 73.18 秒。[第一轮计时](../../output/playwright/v97-journey/en-1796977429626/timings.json) · [英文完整回执](../../output/playwright/v97-journey/en-1796977921370/events.jsonl) · [中转英手改记录](../../output/playwright/v97-journey/zh-1796978130940/events.jsonl)

## V9.4.1 审阅和事实关系

- 已知的校验拒绝在当前卡片显示原因，保留原输入，可直接取消或重提。未知写入结果继续通过回执恢复。真实 Host 接受了两句手改，逐句核实后才获准保存。浏览器回归另注入了旧服务的 422，验证原地恢复。[审阅现场](../../output/playwright/v97-journey/review/review-editable-rejection.png) · [双句手改](../../output/playwright/v97-journey/zh-1796978130940/manual-two.png)
- 确定性复核覆盖指标对象对换、斜杠分隔、从何值到何值、协助职责转移和实体截断。技术名按独立词和内部符号比较。校验仍存在词形和语义覆盖边界，低置信度需要逐条复核。[事实关系实现](../../apps/agent-host/src/tasks/claim-bindings.ts) · [手改路径](../../apps/agent-host/src/memory/draft-feedback.ts)

## V9.4.2 实际申请与面试

- 针对准备材料的 JD 版本回查。跨时间补录时，晚于投递的材料需要本人确认，缺少可靠版本依据时明确显示版本不详。待核实状态保留实际投递时间、渠道和材料，正式确认时再生成申请。旧版机会库 1–6 可读取，使用新字段时升级至 7。
- 按原轮次确认、改期、取消、标记完成。提前保存笔记保留约面提醒，改期后只有一个有效时间。实测两条浏览器路径，一条补录历史申请并核实，一条在保存后直接登记本次投递。[8 个领域场景](../../output/playwright/v942-interview-timeline/domain/after.json) · [跨岗位及异常路径](../../output/playwright/v97-journey/review/review-browser.json) · [直接登记](../../output/playwright/v97-journey/zh-1796978130940/checks.json)

## V9.5 成稿与简历续接

- 工作区优先选同岗位最近的版本，手动编辑已批准内容时建立独立副本。切换语言使用同岗位或合适的通用底稿，必要时建立双语资料的独立视图。英文输出检测可见的缺译字段，允许补译或调整收录。
- 选材授权与文件收录分开。成稿预览复用实际模板和投影，勾选后展示会保存的文字。悬停或聚焦建议时，左侧显示冻结 JD 中词项吻合的原句，匹配结果用于定位。去除最后一个要点时连同空经历标题移出文件，排除项写进本地内容签章。共享审阅须先处理本机排除项。
- 英文回读包含支付唯一约束、重试返回已有结果、仅限预发布压测的 P95 480→190 ms，以及 Redis 协助性质和平台组部署职责。仓储项目与未证实的 Kafka、Kubernetes 均未进入文件。首条有重复连接词，索引句仍只有轻编辑，值得继续改善。[浏览器对照预览](../../output/playwright/v97-journey/en-1796977921370/06-ready.png) · [英文导出回读](../../output/playwright/v97-journey/en-1796977921370/approved.txt) · [手改导出回读](../../output/playwright/v97-journey/zh-1796978130940/approved.txt)

## V9.6 首卡、授权和重试

- 本机推荐经历后由用户核对授权。只在已验证的本机模型及受限范围展示快捷操作。任务绑定模型摘要，发出前后重验，回环代理、模型替换和额度变化触发重新核对。历史草稿不储存授权。
- 每个可用候选单独过事实与语义核验，审阅时可先选择，完成整批后再保存。恢复选择时核对内容、来源和核验结果。中断和撤回保留原有权限检查。
- 支持短改写的快速请求，核验依据输入字节和预留输出预算选择上下文窗口，超过预算保留长窗口。前一次英文走查暴露了反复装载模型的问题。自动推荐另曾被误存为新草稿，遮挡批准回执，已修复并通过定向测试与浏览器回归。[进度与最终核验](../../apps/agent-host/src/kernel/progressive-writing-review.ts) · [前端审阅绑定](../../apps/web/src/lib/career-task-review.ts)

## V9.7 首答复盘

- 原有简历核对入口保留，用户可另选本机模型评估单题。模型选首答分句索引，Host 回填原文，页面再核验来源。模型建议、规则提示和本人复测判断标明来源。调整练习日期保留核对结果，修改首答仅使对应题的分析失效。
- 独立真实模型实验 3/3 的引用均来自本人首答。两个并发问题回答分别引出了原子性和事务回滚追问。压测题因模型扩大到生产条件而显示规则核对。实测耗时 12.730、2.951、4.545 秒。[实测记录](../../output/playwright/v97-interview-answer/acceptance.json)
- 模拟单个列表监听器、每轮五题、输入 20 字，200 轮历史的存储读取从 4,060 次降至 80 次。更新当前笔记仍写入 20 次。该结果衡量内存存储访问次数，不代表磁盘耗时。[计数实验](../../output/playwright/v97-interview-answer/typing.json)

## 最后一轮回归

使用最终构建的 Web 资源、真实 Host 和同一份双语样本，首段等待 8.305 秒，确认后 4.966 秒可审，13.590 秒全部完成。下载首份英文 Word 后回读，复盘再逐条核对实际投递的原句。[完整浏览器检查](../../output/playwright/v97-journey/en-1796978289667/checks.json) · [实测计时](../../output/playwright/v97-journey/en-1796978289667/timings.json) · [导出回读](../../output/playwright/v97-journey/en-1796978289667/approved.txt) · [岗位与成稿](../../output/playwright/v97-journey/en-1796978289667/06-ready.png)

第二套 12 个合成短句在调优前后各运行 5 次。第一次 46/60 有提案，独立审阅仅将 21 次评为实质改善，5 次丢了跨团队协作信息。调整后又发出 97 个本机真实请求，60 次任务中位 1.025 秒，56 次有提案、4 次保留原文。按同一保守评价口径，去除长引导并突出动作及技术的有 21 次（35%），35 次为轻编辑，其余 4 次无改写。跨团队协作对象本轮 5 次均保留。纯调整状语位置、删除 I 和规则轻编辑未计入实质改善。该组调用真实写作节点与确定性校验，未包含整页排版与逐卡语义复核。对照集已经用于调优，仍须在新岗位上做独立验收。**70% 实质改善率目标未达到。** [首轮数据](../../output/playwright/v95-host-quality/1796977573863/results.json) · [最终真模型复测](../../output/playwright/v95-host-quality/1796978203545/results.json)

有一轮脚本只等待「本机模型建议」，遇到正确显示的「范围核对 · 规则提示」时超时。脚本修正后，两类结果均须核对引用来源才能继续。另有一次早期的批准回执切换失败，修复后双岗位复测通过。以上中间失败保留在本地。

| 检查 | 结果 |
|---|---|
| 定向回归 | [Web 137](../../output/playwright/v97-journey/webFinal.log) · [Agent Host 93](../../output/playwright/v97-journey/hostFinal.log) · [核心 13](../../output/playwright/v97-journey/coreFinal.log)，合计 243 项通过 |
| 仓库检查 | [类型检查](../../output/playwright/v97-journey/typecheckFinal.log) · [Lint](../../output/playwright/v97-journey/lintFinal.log) · [性能守卫](../../output/playwright/v97-journey/perfFinal.log) |
| 双岗位回归 | [手动准备](../../output/playwright/v97-journey/v94/v94-browser.json) · [模拟模型和 422](../../output/playwright/v97-journey/review/review-browser.json) |
| 桌面 | [Web 和桌面构建](../../output/playwright/v97-journey/deliveryBuild.log) · [打包](../../output/playwright/v97-journey/distFinal.log) |

## 本机安装

已同步至 [BetterMe.app](../../../BetterMe.app)，应用版本 1.5.0，V9.7 表示求职流程迭代。安装前后核对 894 个 Web 文件及程序包散列，另核对主进程、预加载和两份运行时入口。旧包位于 [回退目录](../../output/.app-backups/job-journey-v97-9t4oijtt/BetterMe.app)。[同步凭据](../../output/playwright/v97-journey/sync.json)

本机临时签名预检提示主应用签名身份变化，镜像助手兼容。安装包和更新后应用均以独立用户目录启动，验证了渲染、招聘服务、正常退出与端口释放。隔离进程中录屏及辅助功能预检结果均为已授权。实际设备画面采集未测。[打包启动](../../output/playwright/v97-journey/packageSmoke.log) · [安装后启动](../../output/playwright/v97-journey/installedSmoke.log)

## 交付与质量边界

测试目录中的原始日志和截图仅保存在本机。首轮和第二轮的模型数据用于发现失败类型，调优后重用相同资料的结果只能用作回归对照。真实站外投递、真人盲审和分机型的长期延迟分布仍需独立验收。
