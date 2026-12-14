# 项目概要能支持哪些判断？

[第二阶段实现与实测](phase-two.md) · [七轮产品决定](../betterme-personal-agent-os-2026-12-12.md)

在已安装工作区依赖的仓库根目录运行，使用 [package.json](../../../package.json) 指定的 Node.js 版本。

```sh
node --import tsx docs/planning/agent-investigation-lab-2026-12-12/compare.mjs
```

实验临时创建订单接入服务、相似的未授权工程和独立授权记录。正常结束或断言失败时清理临时目录。成功会输出六项检查，失败以非零状态退出。无需模型、网络、真实简历或 .NET 环境。

| 对照条件 | 检查结果 |
|---|---|
| 只有项目扫描结果，随后授予目录访问权 | 首次读文件被拒，授权后可读取、复查 |
| 同一路径和工程清单，C# 从直接创建改成区分新建、重复与冲突 | 扫描结果、初诊请求正文和附带摘要的本轮输入完全一致。授权读取的原文、哈希、引用均不同，旧引用失效 |
| 仅修改 README 首段，项目数保持为 1 | 请求正文保持不变。选中摘要时，本轮输入包含变更。去掉摘要时，两版输入相同。未变的 C# 文件仍可用原引用读取 |
| 相邻工程有同名文件和方法 | 授权检索只返回当前工程，跨目录读取被拒 |
| 撤销后再授权同一目录，源码不变 | 旧引用在两个时点都不可用，新读取保留内容哈希并产生新引用 |

**摘要怎样进入对话**　[初诊请求正文](../../../apps/web/src/lib/proactive-resume-intake.ts)只提及项目摘要的数量和局限。[发送消息时](../../../apps/web/src/components/agent-workspace/useCompanionChatSession.ts)，本次明确选择的摘要通过 `context.harvestedProjects` 传入。[本地对话编译器](../../../packages/agent-contracts/src/local-chat-context.ts)把这份上下文和消息组合成本轮模型输入。实验固定同一条消息，分别编译附带摘要和不附带摘要的输入，验证项目名和 README 差异只出现在前者。

**设计含义**　扫描结果适合发现候选项目。两份实现可以共用同一份摘要。需要判断实现时，应回到授权范围内取原文，再核对来源版本。相同内容的哈希不能代替有效授权。

[脚本](compare.mjs) 调用真实的[项目扫描](../../../apps/agent-host/src/local-repo-harvester/service.ts)、初诊请求构造和本地对话编译器、[项目授权服务](../../../apps/agent-host/src/understanding/service.ts)、[Evidence Broker](../../../apps/agent-host/src/understanding/evidence-broker.ts) 和[职业任务读取工具](../../../apps/agent-host/src/kernel/tools.ts)。脚本给定文件与调用顺序，在代码中构造当轮上下文，每次重读前重新查询授权。实验只检验信息差和引用边界，未运行 C#，未检验模型能否自主发现、正确解释或归属这些代码，也未覆盖前端点击、后台撤销传播和端到端采纳。

## 相关模块的回归基线

2026-12-12 在本地工作树运行以下四组已有测试，67 项通过，失败和跳过均为 0。覆盖了现有项目探索与恢复、局部简历审阅、记忆适用性和迁移复测。各自通过不代表新设计已将这些模块串接。

```sh
node --import tsx --test apps/agent-host/tests/project-understanding-task.test.ts apps/agent-host/tests/memory-v8-policy.test.ts apps/agent-host/tests/training-transfer.test.ts apps/agent-host/tests/resume-reading-kernel.test.ts
```

[交互原型](interaction-prototype.html)可单独打开，使用合成记录。第一组只授权本次任务，到下一次保留独立分工声明。第四组明确允许同一目的下持续读取，演示撤回和再次核验。[产品设计](../betterme-general-personal-agent-2026-12-12.md) · [下一步工程验收](integration.md)
