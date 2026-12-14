# BetterMe V9.0–V9.4 求职主流程验收

2026-12-11 · agent-os · [原评审与验收清单](betterme-job-journey-review-2026-12-11.md)

## 从同一个岗位继续

收藏后打开「机会与投递」里的岗位，选择「准备简历」。正文缺失时先补 JD，超过任务长度时选取原文片段。未配置模型也可以直接编辑岗位版。切换岗位再回来，「继续准备」会恢复这个岗位的选材和未发要求。模型使用资料前有单独的授权动作。

核对改写和引用后，将选中的修改保存为独立版本。从回执或岗位里的「本岗位简历」预览、导出或选择投递材料。完成站外操作后，在投递单里登记实际时间和渠道。无法确定平台是否收到时，先记「结果待核实」。核实前仍能查看与下载已保存的简历。

在「今日」打开跟进事项，登记关联申请的邀约。面试后按轮次记下问题，也可直接补记一次面试。每题可独立关联原句，选择要核对的职责、数字、架构或表达。保存笔记后可按需在本机核对、安排练习。完成首答后再独立换题，记录自己的判断依据。达标后可以回查原题、历史作答和依据，也可重新安排。

## 版本与检查

| 版本 | 验收点 | 复查入口 |
|---|---|---|
| V9.0 | J03、J04、J09、J12。反复打开 A 只复用一份工作稿。改 A、切母版、建 B、重开，逐字核对原文。未发选材和晚到响应按岗位隔离。取消收藏保留历史。 | [工作稿](../../apps/web/src/lib/resume-views.ts) · [任务面板](../../apps/web/tests/career-task-panel.test.tsx) · [今日队列](../../apps/web/tests/os-continuity-and-hub.test.tsx) |
| V9.1 | J01、J02。检查官网和地图重复收藏、同公司不同岗、共享门户地址、旧记录歧义、JD 长度和选段来源。切换与重开不会触发模型调用。 | [岗位身份](../../apps/web/tests/opportunity-identity.test.ts) · [地图本地投影](../../apps/web/tests/atlas-local-opportunities.test.tsx) · [JD 快照](../../apps/web/tests/job-journey.test.ts) |
| V9.2 | J05、J06。逐项采纳、手改、保留原文。失效证据逐条拦截。模拟保存后回执丢失，再核对已有稿。编辑 B 时仍可读取和导出 A。 | [逐条审阅](../../apps/web/tests/match-edition.test.ts) · [回执核对](../../apps/web/tests/career-task-reconciliation.test.ts) · [导出回读](../../apps/web/tests/opportunity-editions.test.tsx) |
| V9.3 | J07–J09。未知结果、重复确认、实际投递时间、同岗再投和补录旧申请。邀请与原催询分开处理。已投递、Offer 和复测有独立时限。 | [投递记录](../../apps/web/tests/application-records.test.ts) · [投递单](../../apps/web/tests/application-followups.test.tsx) · [提醒](../../apps/web/tests/opportunity-action-queues.test.ts) |
| V9.4 | J10–J12。断网填写两题，恢复后分别关联经历。核对所投材料与对应原句，保留上一份已确认计划。改稿、未达标、独立换题和重开均有覆盖。 | [离线记录](../../apps/web/tests/interview-notes.test.ts) · [配套服务与 SQLite](../../apps/web/tests/interview-review-source.test.ts) · [练习和复测](../../apps/web/tests/interview-practice.test.tsx) |

## 最终构建的实测结果

| 检查 | 结果 | 本机证据 |
|---|---|---|
| Web 定向回归 | 35 个文件，383 项通过 | [测试日志](../../output/playwright/job-journey-v9/finalTests.log) |
| Agent Host 与 JD 接口 | 33 项通过 | [接口与工作流](../../output/playwright/job-journey-v9/hostRepeat.log) |
| 桌面 | 57 项通过 | [桌面回归](../../output/playwright/job-journey-v9/desktopTests.log) |
| Chrome 手动准备 | 8 项场景检查通过，页面异常 0 条。切到物流岗后仍可导出支付岗并绑定该材料 | [记录](../../output/playwright/job-journey-v9/v94-browser.json) · [指定版本](../../output/playwright/job-journey-v9/v92-pinned.png) |
| Chrome 模拟模型 | 8 项场景检查通过，页面异常 0 条。模型选择和改写各模拟一次，实际批准、存稿、下载、确认投递，面试时逐字核对已批准原句 | [记录](../../output/playwright/job-journey-v9/review-browser.json) · [审阅](../../output/playwright/job-journey-v9/review-v92-approval.png) · [复盘](../../output/playwright/job-journey-v9/review-v94-review.png) · [达标回查](../../output/playwright/job-journey-v9/review-v94-retest.png) |
| 工程检查 | 类型检查 18 项构建任务通过，ESLint 零警告，静态性能检查 1,686 个文件无违规 | [类型](../../output/playwright/job-journey-v9/repoType2.log) · [Lint](../../output/playwright/job-journey-v9/finalLint.log) · [性能](../../output/playwright/job-journey-v9/guardFinal.log) |
| macOS arm64 | 安装包和本机应用均通过隔离启动、渲染、招聘服务、退出和端口释放验证。889 个 Web 文件与浏览器验收构建逐一一致 | [打包验证](../../output/playwright/job-journey-v9/smokePackage.log) · [同步记录](../../output/playwright/job-journey-v9/sync.json) · [安装后验证](../../output/playwright/job-journey-v9/installed-smoke.json) |

V9.0–V9.4 是求职流程的迭代编号。Electron 应用版本为 1.5.0，使用本机签名和原有本地角色资源。旧包位于 `output/.app-backups/job-journey-v94-teuxqoed/BetterMe.app`。上表为最终分组结果，早期各版重叠回归未重复计入。

## 复现与边界

在仓库根目录依次运行。脚本使用临时账号、临时 Host 数据目录和新 Chrome 上下文。浏览器只访问回环地址。两条路径使用合成的支付岗和物流岗。每次运行后查看 [浏览器证据目录](../../output/playwright/job-journey-v9)。

```sh
pnpm desktop:build --concurrency=1
node --import tsx scripts/verify-job-journey.mjs
node --import tsx scripts/verify-job-journey.mjs apps/web/dist review
```

- 主路径在浏览器里实际编辑、刷新、下载并解析 DOCX、模拟站外投递回执、登记邀约、断网记题，随后经本机 HTTP 接口写入复盘快照并核对，再从首页打开原题并完成练习和复测。
- 审阅路径给本机 Host 注入确定性的合成模型响应。授权、工作流、来源检查、回执、版本保存、导出和读回走应用入口。结果衡量流程连通性，模型写作质量另计。
- 日期用合成时间和受控时钟推进。并发回归覆盖过期版本、跨窗口事件和当前页输入保护。真实多人长期使用、极短时间内多进程同时写入、招聘网站实际提交和真人面试均未实测。
- 复盘原文保存在本机账号对应的文档、岗位和轮次下。点核对时仅传已关联的问题和对应的简历原句给本机工作室，回答与待改进文字留在笔记中。核对给出澄清方向，复测达标依据来自用户本人。
