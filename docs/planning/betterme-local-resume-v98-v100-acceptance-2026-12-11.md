# BetterMe V9.8–V10.0 本地简历诊断验收

2026-12-11 · macOS arm64 · Ollama 本机 Gemma 4 E2B QAT · 真实推理，隔离合成简历

## 同一个问题，三个版本

使用「根据当前的简历有什么建议」作为回归问题。样本有 6 段经历、38 条不同原句，包含预发布压测、仅参与测试、其他团队负责上线等边界。原始用户任务只用于上一轮离线定位。此次测试另建账号和运行目录，真实简历、个人草稿及正式投递均不参与评测。[原故障分析](../research/betterme-local-context-2026-12-11.md)

| 阶段 | 验收路径 | 实测 |
|---|---|---|
| 旧版 | 固定 4,096，双份上下文，原问题 | 首次调用只完成规划，7.373 秒后报 `local_chat_context_limit`，0/38 条原句进入模型 |
| V9.8 | 同一问题与窗口，匹配模型词表 | [冷启动 13.652 秒](../../output/playwright/v98-v100-local/v98-full.log)，两次调用。阅读输入 1,449，覆盖 38/38 |
| V9.8 | 加长每条经历，模拟词表接口不可用 | [四批 19.295 秒](../../output/playwright/v98-v100-local/v98-staged.log)，已读计数 7、20、32、38。第一个批次在 5.739 秒通过内核检查 |
| V9.9 | 4K，预置 24 轮历史后先问整份，再指定最后一段 | [8.635 秒和 6.846 秒](../../output/playwright/v98-v100-local/v99-final.log)。折叠 17 条历史提问，阅读输入从 1,732 变成 739。第二轮仅装载指定经历 6 条，引用 E6.1 |
| V10.0 | 透传运行时状态，冷启动，24 轮历史和定向追问 | [默认 4K，12.646 秒和 6.602 秒](../../output/playwright/v98-v100-local/v100-natural.log)。两次阅读均包含首轮职责和测试环境约束 |
| V10.0 | 透传运行时状态，冷启动，长简历 | [自动选择 8K，10.787 秒](../../output/playwright/v98-v100-local/v100-adaptive-verified.log)。阅读输入 3,461，预留 768，覆盖 38/38 |

## 四档窗口

同一合成样本，每档各做一次冷启动和一次立即重复。模拟服务只控制预检报告的窗口，实际请求发送到本机 Ollama，每次核对 /api/ps 中的运行窗口和模型摘要，同时要求禁用截断与位移。自然选窗用例则直接透传 /api/ps。各档调用均为规划、阅读各一次，实际输入分别为 593、1,474，输出为 50、281。8 次都拿到可回查的建议。

| 窗口 | 冷启动 | 热启动 | 冷 / 热预填充合计 | 冷 / 热采样 RSS 峰值 MiB |
|---:|---:|---:|---:|---:|
| 4,096 | [9.655 秒](../../output/playwright/v98-v100-local/v100-4096-cold.log) | [6.372 秒](../../output/playwright/v98-v100-local/v100-4096-warm.log) | 1,043 / 145 ms | 4,331 / 4,172 |
| 8,192 | [12.954 秒](../../output/playwright/v98-v100-local/v100-8192-cold.log) | [7.592 秒](../../output/playwright/v98-v100-local/v100-8192-warm.log) | 1,338 / 164 ms | 3,662 / 3,722 |
| 12,288 | [10.413 秒](../../output/playwright/v98-v100-local/v100-12288-cold.log) | [6.326 秒](../../output/playwright/v98-v100-local/v100-12288-warm.log) | 1,030 / 170 ms | 3,922 / 3,960 |
| 16,384 | [10.018 秒](../../output/playwright/v98-v100-local/v100-16384-cold.log) | [6.371 秒](../../output/playwright/v98-v100-local/v100-16384-warm.log) | 1,046 / 145 ms | 4,038 / 4,037 |

以上耗时从内核发起到答复落盘。每档只有单次冷热样本，受系统当时负载影响。RSS 以 500 ms 间隔采样 Ollama 进程树，可能包含其他进程共享的页面，不能据此比较精确显存成本。四次热启动均报告命中 2,057 个缓存 token。4K 下热启动两次调用共花约 5.35 秒生成内容，预填充合计约 0.15 秒。

## 实现与边界

- V9.8 以原始授权快照为准，模型使用短引用。支持本地 GGUF Gemma 4 词表时本机分词并给聊天模板留余量，缺元数据时保守估算。超限按经历、原句、Unicode 安全片段分批。多批核验后按批交错选取建议，引用来自原句。成稿和复核按各自预算重装证据，编辑必须取得完整目标字段。[分词器](../../apps/agent-host/src/tasks/local-token-counter.ts) · [分批与选句](../../apps/agent-host/src/kernel/resume-reading.ts) · [事实校验](../../apps/agent-host/src/kernel/resume-advice-guard.ts)
- V9.9 用授权目录及原始编号定位，复核内容指纹，历史优先保留首轮目标、近期消息、用户明确的限制与更正。相关性和时间决定可选历史。每轮原文仍在原会话中。当前提问本身过长、必需约束已超过窗口或可编辑原句无法完整装载时，系统会保留草稿并提示用户。[授权目录](../../apps/agent-host/src/kernel/resume-map.ts) · [历史管理](../../apps/agent-host/src/kernel/chat-history.ts)
- V10.0 以运行窗口、机器容量、内存压力及材料规模选择档位。同一 Host 内的本机 Ollama 任务进入可取消的串行队列。沿用用户已固定的运行窗口，资源允许时可为本会话自动加载的模型升档。负载临界时收缩。时间与缓存数据来自原生回执。[资源策略](../../apps/agent-host/src/tasks/local-resource-policy.ts) · [队列](../../apps/agent-host/src/tasks/local-inference-queue.ts)
- 38/38 表示模型输入覆盖和分批完成。明确的夸大、指标漂移和占位数值受到程序核查，建议的专业性仍需用户审阅。测试中发现且加入防回归的例子包括把“参与”升级为“负责”、将待补证写成已采取行动、虚构 X% 效果。[事实回归](../../apps/agent-host/tests/resume-advice-guard.test.ts) · [中断恢复](../../apps/agent-host/tests/resume-reading-kernel.test.ts)

## 重放方式

在仓库根执行下列命令。需要已安装的本机 E2B 评测别名，`--cold` 会先核验模型摘要并卸载该评测别名。全部数据由脚本构造。日志和截图位于本机 output 目录。

```sh
pnpm exec tsx apps/agent-host/scripts/eval-local-resume-context.ts --window=4096
pnpm exec tsx apps/agent-host/scripts/eval-local-resume-context.ts --window=4096 --long --estimate
pnpm exec tsx apps/agent-host/scripts/eval-local-resume-context.ts --window=4096 --history=24 --followup
pnpm exec tsx apps/agent-host/scripts/eval-local-resume-context.ts --natural --cold --long
```

## 侧栏实机回归

在本机隔离 Chrome 中用临时账号导入包含 6 段经历、38 条加长原句的合成简历。通过设置选中本机模型，在「伴写对话 → 自由对话」开启本轮授权，填入截图原问题，只点击一次发送。测试逐次检查 Ollama 模型摘要、运行窗口、输入和输出，核对 UI 的每条最终引用及预览清理。

| 从用户点击发送起 | 可见结果 |
|---|---|
| 0.33 秒 | Host 已接收请求 |
| 13.95 秒 | [首条已核验建议](../../output/playwright/v98-v100-local/web-live-ZxwR1R/01-preview.png)，首批 32/38 |
| 21.11 秒 | [完整答复](../../output/playwright/v98-v100-local/web-live-ZxwR1R/02-answer.png)，两批分别读取 32 和 6 条，三条引用均可在对应原句中逐字找到 |
| 21.61 秒 | [执行详情](../../output/playwright/v98-v100-local/web-live-ZxwR1R/03-runtime.png)核对完成，预览已清除，输入框为空，原授权仍在 |

这次试验使用构建后的 Web 资源和本机 Host，3 次模型调用均为 4,096 窗口，输入分别为 593、2,967 和 782。首批建议只经私有任务查询回到当前授权会话。完成、暂停、跨账号、材料变更或撤回授权时清除临时预览。模型有时会在建议中复述原句，阅读体验仍有改进空间。[发送前](../../output/playwright/v98-v100-local/web-live-ZxwR1R/01-authorized.png) · [逐条核验报告](../../output/playwright/v98-v100-local/web-live-ZxwR1R/report.json)

## 工程验收

- [Host 定向回归](../../output/playwright/v98-v100-local/host-tests-final.log) 111/111，包含运行时、按需取证、越界保护、超长片段、断点恢复、队列及窗口策略。
- [Web 定向回归](../../output/playwright/v98-v100-local/web-tests-latest.log) 51/51，包含原处恢复、旧版失败记录、预览隔离、统计口径与窗口显示。
- [类型检查](../../output/playwright/v98-v100-local/typecheck-final.log) 11/11 包通过，ESLint 通过，静态性能检查覆盖 1,724 个文件。[桌面构建](../../output/playwright/v98-v100-local/desktop-build-final.log) 9/9 任务成功。


## 本机应用与回退

已更新 [BetterMe.app](../../../BetterMe.app)。V9.8、V9.9 与 V10.0 指功能迭代，应用包沿用仓库版本 1.5.0。打包时 Electron Framework 签名第一次失败，打包临时目录自动清理后，使用项目自带的 electron-builder 对同一产物重试签名成功。安装前后均通过 macOS 严格深度签名校验。主应用使用本地临时签名，权限身份预检显示主应用有变化，镜像助手兼容。隔离启动中录屏及辅助功能权限均为已授权，未操作真实设备。

- 安装前后隔离启动均验证渲染、招聘服务、正常退出与端口释放。[安装前启动](../../output/playwright/v98-v100-local/packaged-smoke.log) · [安装后启动](../../output/playwright/v98-v100-local/installed-smoke.log)
- 895 个 Web 文件逐一核对。主进程、预加载脚本、运行时服务和 Worker 与本次构建逐字节一致。原应用已通过同卷原子交换保存，历史备份均保留。[同步记录](../../output/playwright/v98-v100-local/sync.json) · [原应用](../../output/.app-backups/local-context-v100-v4t3_e2j/BetterMe.app)
- 使用安装包内 Web 资源、隔离 Host 和本机 Gemma，再跑一次真实 4K 浏览器流程。首条建议 14.721 秒，完整答复 22.276 秒，38/38 原句进入阅读，3 处引文逐字核对通过。此记录与桌面进程启动检查分别完成。[首批建议](../../output/playwright/v98-v100-local/web-live-xQvsBB/01-preview.png) · [完整答复](../../output/playwright/v98-v100-local/web-live-xQvsBB/02-answer.png) · [执行详情](../../output/playwright/v98-v100-local/web-live-xQvsBB/03-runtime.png) · [回执](../../output/playwright/v98-v100-local/web-live-xQvsBB/report.json)

