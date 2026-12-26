# Intelligent UI P01 发布候选合并定向回归（2026-12-24 17:21–17:23 CST）

来源： [P01 发布门禁](./intelligent-ui-p01-release-gate-2026-12-24.md)。**不是发布批准或全面真实模型测试。**

## 候选锁定

- HEAD：`05d5aac1dd5b4c15ac72b963078b9e464fb2fe0e`，另有未提交修改。
- 改动清单：290 个源码/测试/相关配置路径，以 Git HEAD + 各已修改或未跟踪且非忽略的源码路径、SHA256（被删除则为 deleted）按字典序构成候选指纹。
- 测试开始和结束 SHA256 相同：
  `5fbb364dff0eb1b7dc44508800422c0778ea6ea8e1565268063b18c70f139351`
- 指纹用于本次回执对账，不等同提交 SHA 或完整安装包哈希；没有把用户数据、完整凭据、思考内容或模型候选放入回执。
- 单分片互斥锁、单测试并发、Node 384MiB cap；合成 provider/临时账号/隔离任务。未运行真实商业模型、未开启额外浏览器、未重启/覆盖安装的 BetterMe.app、未推送。

## 真实执行结果

| 范围 | 结果 | 进程计时 | 可证内容 |
|---|---:|---:|---|
| Host A（9 test files） | 80/80 | 17.460s | Program 草稿 admission / QuickJS host & worker / route、隔离和 stale lease；L2 admission/preview route；BMUI parser/attempt；provisional progress 收回 |
| Host B（12 files） | 68/68 | 19.234s | Antigravity idle/hard deadline 的合成真实协议回执，OpenCode/直连模型 identity provenance，修复/降级、resume exclusion、能力账本 |
| Web（8 files） | 84/84 | 11.344s | L1/L1.5 编排及交互、L2 scriptless/opaque read-only、locale/theme/contrast、最新 range intent + confirmed state、timeout guidance |
| QA oracle/receipt（2 files） | 11/11 | 137ms | 合成 oracle、时耗回执相关性及不伪造计时 |
| exact Host contract fixture（1 file） | 2/2 | 996ms | Host 对 oscillator 留出题/P01 承认可信画面变更 |
| **合计** | **245/245** | 串行分片进程时长见上 | **合成合并回归，无真实模型成品证明** |
| Contract TypeScript | **失败/blocked** | 约4s 至 OOM | 384MiB cap，`tsc -p tsconfig.json --noEmit` live heap 381.3MiB 时 V8 `Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory`，SIGABRT / exit 134。不是已观察到的 TS 类型错误，但也没有类型成功回执。 |
| 定向 ESLint（125 个改动相关 TS/TSX） | **失败** | 7.91s | 1 error，1 warning，exit 1，见下 |
| git diff --check | 通过 | — | exit 0 |

### ESLint 未通过的精确位置

1. `apps/agent-host/tests/progressive-reply-blocks.test.ts:106:95`，`no-useless-escape`（单引号字符串内的多余双引号转义）。修复必须保留 fixture 的实际 JSON 逃逸场景与覆盖。
2. `apps/web/src/components/agent-workspace/useCompanionChatSession.ts:768:5`，`react-hooks/exhaustive-deps`（missing dependency: `followup`）。应保持 effect 稳定、明确使用的 mutate 引用及 owner scope，不用 suppression 隐藏问题。

责任 Agent 已将两个位置报告主 Agent。当前冻结候选未改运行源码；需要修复后重新计算候选哈希，并至少复验直接相关项及 lint，不把旧指纹回执用于新候选。没有主动增大 heap 或用 `skipLibCheck` 等降质方式绕过 typecheck。

### 机制计时说明

Host A 的独立 warm worker 100 个 acknowledged frames：cold 166.60ms，warm p50 1.11ms、p95 1.87ms（不含浏览器 DOM/绘制、模型调用或真正 UI FPS）。混合 program initialization + eight sampled interactions：503.58ms，是真 QuickJS Host 合成验收，不是实际模型输出速度或用户端渲染速度。

## 指令（复现）

各行分别在 QA 锁中串行执行，`NODE_OPTIONS=--max-old-space-size=384` 为本次合成测试上限。无真实凭据。

```sh
# cwd apps/agent-host
node --import tsx --test --test-concurrency=1 tests/program-ui.test.ts tests/program-ui-route.test.ts tests/program-ui-local-worker.test.ts tests/offline-html-admission.test.ts tests/offline-html-preview-route.test.ts tests/progressive-reply-blocks.test.ts tests/native-progressive-reply.test.ts tests/bmui-author-stream.test.ts tests/bmui-author-attempt.test.ts

node --import tsx --test --test-concurrency=1 tests/native-opencode-dispatch-receipt.test.ts tests/direct-dispatch-identity.test.ts tests/antigravity-acp.test.ts tests/reply-block-repair.test.ts tests/reply-block-repair-kernel.test.ts tests/presentation-recovery-boundaries.test.ts tests/cloud-presentation-fast-path.test.ts tests/presentation-resume-boundary.test.ts tests/chat-source-exclusion.test.ts tests/ui-capability-ledger.test.ts tests/ui-capability-shadow-kernel.test.ts tests/reply-document-v2.test.ts

# cwd apps/web
pnpm exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 tests/program-ui-renderer.test.tsx tests/program-ui-design-language.test.ts tests/offline-html-app-preview.test.tsx tests/offline-html-dev-origin.test.ts tests/bmui-static-preview.test.tsx tests/reply-document-ui.test.tsx tests/workspace-themes.test.tsx tests/antigravity-timeout-guidance.test.ts

# cwd repo root
node --test --test-concurrency=1 scripts/verify-program-ui-motion.test.mjs scripts/qa-task-timing-receipt.test.mjs
(cd apps/agent-host && node --import tsx --test --test-concurrency=1 ../../scripts/verify-program-ui-motion-contract.test.mjs)
pnpm --filter @better-me/agent-contracts typecheck
```

定向 lint 按冻结变更清单筛选 Host/kernel、能力、tasks、native、Antigravity、sandbox，Web agent workspace/services/lib/server/tests，shared agent-contracts 中 program/repair/native/presentation 等有关的改动 TypeScript 文件，35 个一批；实际 125 个，4 批。

## 下一门禁

资源验收时 memory_pressure 可用比例 40%，Swap 剩余约 1432MiB，磁盘约 18GiB。**正常运行时真实商业模型对照正在由主 Agent 负责**；本回执不含那轮结果。合同类型检查需在适当 heap 下重新执行，完整双端 build（此前 1GiB cap Web tsc OOM）、真实浏览器陌生题目、模型矩阵、CI 均待独立完成；禁止将本报告的合成结果标为真实模型通过或替代实际安装/发布门禁。
