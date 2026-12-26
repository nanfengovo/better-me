# Intelligent UI 原生设计语言双端构建回执 · 2026-12-24 16:49 (UTC+8)

## 候选及执行边界

本次候选是原生渲染、设计语言、范围控件及 SVG 标签主题适配代码冻结后的当前工作树，尚有其他并行开发未提交改动；并非独立已签名提交或安装包。不得把本次结果当作完整发行版或 CI 结果。

- 使用本机共享 QA 排他锁、Turbo 单并发；没有启动真实模型请求、额外浏览器、重启服务、删除用户数据、终止用户进程、推送或覆盖已安装 BetterMe.app。
- 16:48 构建前磁盘约 19GiB 可用，系统 memory_pressure 报告可用比例 35%，Swap 9448.69/10240MiB。主 Agent 同意 Build 独占、Node 1024MiB heap cap。
- 核验命令：

```sh
NODE_OPTIONS=--max-old-space-size=1024 pnpm desktop:build --concurrency=1
```

## 结果（未通过）

| 步骤 | 结果 |
| --- | --- |
| @better-me/opportunities | cache hit |
| @better-me/core | tsc 完成 |
| @better-me/source-adapters | cache hit |
| @better-me/storage | tsc 完成 |
| @better-me/agent-contracts | tsc 完成 |
| @better-me/job-service | cache hit |
| @better-me/web | **失败（tsc -b）** |
| @better-me/agent-host / @better-me/desktop | 无完整构建成功回执 |

Turbo 汇总 **6 successful / 8 total、3 cached、32.668s**，退出码 134。Web `tsc -b` 于约 14s GC 时存活对象 1016MiB，出现 V8 `FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory`，随后 `Abort trap: 6`。这次失败是触达指定 Node heap 上限的直接证据，不是已发现的 TS 类型错误，也不是操作系统已明确杀进程；无法由该结果推断全端没有源码问题。未到 Vite 构建完成，未获得 Electron 候选成品。

临时完整日志保留在本机 QA 日志目录。结束时 Swap 9890/10240MiB（仅余约 350MiB），磁盘仍约 19GiB 可用，锁释放；无新增已跟踪 dist 文件改变。未盲目增大上限重试。

## 仍待验证

- 原生设计语言独立测试 2/2，原生渲染/范围控件关联线 55/55（由责任 Agent 单独记录），不能代替双端 build。
- 构建失败，不开展原计划下一个隔离浏览器 oscillator 验收。已有 QA 脚本会使用真实 Vite GET 白名单代理、独立 loopback Host/账号、合成 provider、独立 headless 浏览器；真实 side browser 模型任务与之严格区分。
- 下一次资源稳定、并行构建停止后，先复核候选源码状态再重跑单并发双端 build；构建完成才能对候选 Web/桌面入口进行隔离验收。暂不替换用户已安装应用，不能把源码测试或现存桌面版本当成候选实测。
