# 领域执行器与统一准入 · 2026-11-23（第六片）

## 本片边界

承接第五片多轮任务预算收尾，在同一 `AgentTaskKernel`、`TaskRunLifecycle`、`TaskJournalStore` 和账号计量之上迁出三类任务的执行编排。不是创建第二个 Agent 内核或改变领域交付协议。主内核 `apps/agent-host/src/kernel/service.ts` 从 1941 行降至 1785 行；新增模块是显式边界与适配的代码，不把主文件减少量冒称全仓代码量或延迟下降。

| 模块 | 职责 |
| --- | --- |
| `task-execution-context.ts` | 当前运行绑定的检查点、预算准入及一次性模型发送；模型相位由 Kernel 绑定，成功持久准入后才可派送 |
| `paged-decision-executor.ts` | JD 匹配与模拟面试共同的页证据挂载、模型观测/全文审计、错误修复、页准入、终止与交付；领域各自解析、取证、对话相位及最终回执 |
| `studio-committee-executor.ts` | 多角色委员会流程、完整 wire 回放、逐阶段预算约束、源码复核和最终报告；复用同一执行上下文 |
| `service.ts` | 所有者写锁、原 SQLite 检查点、根及账号实际资源预留、权限/代次检查，提供 typed store 绑定及专用返回归档 |

## 不变量

- `bindTaskExecution` 只从 Kernel 的 `checkedAny` 和已有 `reserve` 组装执行上下文。模型阶段固定，模型准入返回单次使用的 send；失败的检查点不会返回可发送句柄，暂停/撤销后仍由原 runtime 当前运行检查拒绝。不能由领域 runner 选择其他运行时或绕过模型准入。
- JD 和面试共用决策循环及预算分页适配。保留原输出标识、真实观测、超长 artifact、修复上限、精确请求、页不足一次收尾纠正及相关人审状态。面试拒绝按原 turn 和 phase 隔离；不自动评估、不把引用当验证。
- 委员会保存原 canonical wire key；实际发送提示与预算信息照常审计。需用真实预算完成源码/证据校验及当前角色决策；只重播已完整验证的 wire。专用 `archiveReturned` 在 Kernel 内以原 owner/代次保存迟到输出，只有当前有效运行才能写 partialOutput，旧返回不 adoption、不重启或追加新的完整回放。没有向 runner 暴露原 writer 或原始 reasoner。
- 没有改变持久 task schema、公共 API、运行/根账关系、账号保留格式或默认额度，也没有新的未授权资料读取、自动恢复、发布或实际简历修改。

## 本机回归

- Mac 原工作区 `agent-os`，沿用现有本机开发依赖、隔离夹具与合成 reasoner。完整 24 文件 Host 回归 260/260（0 fail/skip），耗时 103.4 秒；最终 stale-turn 拒绝和格式收敛后再跑 JD、面试、委员会 31/31（31.9 秒）。这 31 项包含在 260 项范围内，不相加。原测试期望未修改。
- 尤其验证最后一槽不发徒劳读页、耗时不足停在当前面试相位、同根/账号共享预算、原结果超长完整保留、重启不自动重播、委员会完成 wire 恢复与撤权迟到保存、来源变化停止、关机后无新派送。
- Host TypeScript、五个本片相关源码 ESLint、`git diff --check` 通过；`pnpm desktop:build --concurrency=1` 11/11（9 cached）。仅构建，不替换 BetterMe.app 或启动/恢复个人任务。
- 无真实模型消耗、无个人数据迁移或写入、无安装版刷新、无 Git commit/push。本片没有改前端，不声称整个产品或全部测试完成。

## 下一步

先提取共享有界单次输出流程（JD OCR/JD intake/Coach/Studio analysis 等）：统一真实准入、完整原文归档、有界修复与验证，保留各自输入（多模态、schema、权限）及交付条件。随后再处理自由对话/精炼和普通简历、项目理解的独立协议，避免把不同职责强塞到同一个循环。另需根成员并发/长回执增长基准、真实模型质量和真实升级回退验收。
