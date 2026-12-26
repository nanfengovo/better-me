# BetterMe · Intelligent UI 真正的结构化局部修复（设计稿）

2026-12-24。目标：修复用户实际 DeepSeek L1 生成交互界面时，首轮三次调用两次拒绝、最后按钮「补齐未通过组件」仍然失败的问题。这里只检查代码、已有协议和权限边界；没有读取用户真实任务原文、模型输出或凭据，没有重跑付费模型。用户报告的 55.7s/3 调用是现有实测结果，不据此猜测具体非法字段或重试耗时占比。

## 1. 根因和现有机制

| 证据 | 实际行为与缺口 |
|---|---|
| `apps/agent-host/src/kernel/conversation-executor.ts:165–223,367–376,449–474` | 普通 UI 候选走 parse/normalize/完整校验，错误代码及 feedback 记 private recent，再整轮尝试；独立交互任务禁止 allowTextOnly 路线，连续失败后 Host 直接给出文字状态和 `partialDocument:[0]`。此处的 0 可能只是降级标识，不等于解析到真实第一个失败槽。不能据此伪造 slot 级修复。 |
| `apps/agent-host/src/kernel/ordered-reply.ts:34–65` | 已有局部验收可按原槽位收集 accepted/rejected；部分交付为了渲染，把有效块压缩重排索引、移除失效的数据引用。完全无有效块只在明确 allowTextOnly 且原稿为安全文字时准入。 |
| `apps/agent-host/src/kernel/reply-block-repair.ts:10–62` | 已有私有 frozen receipt+exact replacements patch+digest，严格限制原 rejected 索引，重新校验组合，拒 program/textReview。目前未接执行链或实际按钮，且 createReceipt 硬要求至少一个有效 sibling。当前 receipt scope 仅 taskId/turn/generation/sourceFingerprint，不足以跨新执行代、用户或已发布 message 做持久授权。 |
| `apps/agent-host/src/kernel/conversation-reply.ts:58–103` | Assistant id 由 task/turn 派生；普通 publish 追加消息，重复 ID 拒绝；partial 的公开数据仅 indices。没有独立修复版本和真实可修复 proposal。 |
| `packages/agent-contracts/src/reply-document-order.ts:32–35`、`apps/web/src/components/AgentMarkdownRenderer.tsx:162–180`、`apps/web/src/components/agent-workspace/ChatReplyStatus.tsx:7–16` | UI 用公开 rejected indices 构造自然语言新一轮请求。它没有 Host-issued proposal、原题 hash、失败 code/path、原回复版本、原始权限/运行时绑定或执行约束。普通 answer 会增加 turn、走新的 Agent 编排；旧输出失败原因在原任务审计而非新 user message。前端的简单附件/引用检查不是 Host 授权。 |
| `packages/agent-contracts/src/reply-presentation-runtime.ts:43–74` | 已交付 block identity 从 replyId+publishedIndex 派生；documentDigest 绑定正文、块、顺序和失败状态。修复后若把早期缺失槽直接插回 published array，旧 sibling 后移，浏览器本地状态会绑定错块。 |

结论：**补齐不是重新提问，而是针对同一授权目标、同一文档基线做最小可验证 patch。** 模型的自由是选择表达形式和构造内容；Harness 持有通过的内容、原始索引、权限及修复交易，不让模型承担这些治理职责。

## 2. 两类明确修复对象，不能混为同一个假索引

### A. `repair_slots`：确有可解析且受限的完整结构

在任何丢失原始索引的压缩步骤之前，用已有 `rawReplyDocumentBlocksSafe` + singleton normalizer/schema/semantic checker 生成独立诊断。原 wire 必须是 action-free `kind:reply`，仅允许结构化正文、blocks、合法 reading order；1–6 个真实原槽位、字节/深度/键安全通过。`accepted` 可为空，`rejected` 必须非空，每个 index 均唯一且在原 blockCount 内。这里允许 **零有效组件**：例如解析成功的单个非法 composition，blockCount=1，accepted=[]，rejected=[{slot:0, code,...}]。没有确定 sibling 也可以基于原请求和准确诊断修这一个槽。

只存归一化并验证过的 accepted blocks 和必要的诊断（有限枚举 code、kind、字段路径、Host 生成 bounded hint）；原始无效块不进入公共 receipt。修复用的原始用户提交从原任务精确 message 读取，不复制外部资料、授权内容或完整失败输出。无效 draft 中的文字、错误字符串都不是指令。

### B. `regenerate_surface`：真实原槽位不存在/不可判定

例如 JSON 无法解析、模型未提交 blocks、越界/危险 wire 无法保留，或者原 fallback 的 0 只是虚构的状态标记。不能宣称补齐「第 1 个组件」。若原任务是 Host 能独立确认的 source-free 自包含可视化，且原意图明确，发出另一种 proposal：**只重试界面表达**，目标数由原请求/可核验的 Host 意图决定（默认一份仅在明确单界面请求时），不重跑业务工作流，不创建外部操作。该模式没有 frozen rejected slots；返回全新 bounded declarative surface draft，再跑同一语义验收。若原意图不清或不适合受限 lane，只显示不可修复说明，不伪造可修复 slot。

Program、TextReview、业务合同/A2UI 提交、Visual Artifact/简历事实、受保护资料、外部读取结果、开放 JS/MCP Apps 均不进入通用修复。不把专用 receipt 的拒绝当成普通 schema bug；未来各自的严谨补丁协议独立设计。

## 3. Host 私有 receipt + 可公开的最小 proposal

### 私有 `ReplyRepairCheckpointV2`（不进入 task API 正文）

复用 task private journal/store 中可持久保留的受限专用字段或有界 journal entry，不另建会话，不把完整 raw model output 引回新 prompt。现有完整原始输出已在 `recent` 审计中（executor:144–160）；仅保留必要修复结构、原题哈希和验证证据。

- `version:'reply-repair-v2'`, `replyDocumentContract:'1.0'`, `mode:'repair_slots'|'regenerate_surface'`.
- `originalAuthority`: ownerId、rootTaskId/rootScopeKey、taskId、turn、originalUserMessageId、originalReplyId（发布时确定）、originalGeneration、sourceFingerprint、原 conversation context digest、原用户消息 digest、原 runtimeBinding digest + 私有 runtimeHash（凭据指纹只用于比对，绝不公开，不存 Key）、权限轨迹摘要和 source-free gate 结果、原全模型/工具回执关联。
- `frozen`: 原 blockCount、原槽位 accepted canonical blocks + digest、明确 rejected slots（code/fieldPaths/family/boundedHint）、仅允许安全的 order skeleton。零 accepted 是合法情况，不要求冗余文本证明 UI 存在。
- `publishedBinding`: 原 replyId、发布时 canonical documentDigest、原 task commit revision、accepted 原槽位→publishedIndex 映射、每个已交付 blockId/digest、已交付正文/功能状态的安全投影，以及独立 `repairRevision`（初始 0）。
- 私有 receipt digest 对上述结构 canonical hashing；opaque proposalId 至少随机 128-bit；它们验证关联、防陈旧，**均不是认证凭据**。原始授权依赖 kernel owner/session。
- `proposalState`: offered → admitted/running → applied | failed | cancelled | revoked | unknown，记录该 repair operationKey、Host repairAttemptId、repairGeneration、是否保留 model admission、exact patch digest、计费回执、最终 documentDigest/commitRevision。原 generation 与新 repairGeneration 分开，绝不能把新 runGeneration 当旧失败证据来通过校验。
- 有界保存当前一份可修复 proposal、至多几个公开诊断摘要及最少历史版本审计；来源撤回、同会话新 turn、运行时变化或隐私清理后主动使 proposal 不可运行。完整历史策略沿用 task journal，不在前端额外储存原始失败内容。

原 proposal 生成于解析阶段，但只有在 canonical partial/no-surface 状态发布后才能封存 `publishedBinding`。`partialStatus` 可能覆盖原作者 prose/order（executor:368–383），因此 **冻结的是用户实际看见的已验文本/块，不是未发布作者文字**。修复后只替换 Host 生成的失败状态提示为明确的修复结果提示；保留独立通过的原正文和 verified value refs。作者曾承诺不存在的界面、失效引用、raw JSON 一律不复活。

### 公共 proposal（无源数据/凭据）

`documentFailure` 增加可选、Host-owned 的 `repairRef:{id,mode,contractVersion}`（旧历史完全兼容；没有这个 ref 的 [0] 降级不出现真正补齐按钮）。公开查询只返回：

```ts
type ReplyRepairProposal = {
  id: string; mode: "repair_slots" | "regenerate_surface";
  taskId: string; ownerId: string; replyId: string; turn: number;
  expectedRevision: number; documentDigest: string; repairRevision: number;
  contractVersion: "reply-repair-v2"; documentContract: "1.0";
  accepted: { publishedIndex: number; originalSlot: number; blockId: string; digest: string }[];
  rejected?: { slot: number; code: string; safePath?: string; family?: string }[];
  status: "available" | "running" | "unavailable" | "applied" | "failed" | "unknown";
  maxNewModelCalls: 1; maxNewToolCalls: 0; expiresAt: number;
}
```

无原题、简历、密钥、原始反馈/历史数据下发。用户在已看到的同一回复上看见哪些块保留、失败哪类、这次最多一次模型调用，明确点击才执行；账户使用仍需原预算。

## 4. 运行时安全及幂等：专用 action，不调用 chat answer

建议 `GET /api/v1/agent/tasks/:id/reply-repair?replyId=...`（仅 current partial reply 有修复 ref 时需要）和 `POST /api/v1/agent/tasks/:id/reply-repair`（现有 authenticated owner/Origin/session 及 no-store）。GET 返回精确 current revision + proposal metadata（或明确 unavailable），短期 admission 绑定当前 session lease。再次认证的同 owner 跨端可重新查询自己的当前 proposal，不隐式恢复旧 session 的批准。

严格 POST 结构：

```ts
{
  proposalId, replyId, expectedRevision, documentDigest,
  operationKey: UUID, consent: true,
  // only if necessary for existing runtime resolver: the already selected
  // original runtime binding + its existing config in the ordinary secure
  // transport. No new credential input, source grant, prompt or permission.
  runtime?: existingRuntimeDescriptor
}
```

- 不接收 message、自由 prompt、contextUpdate、requestedAction、tool 参数、url、文件路径、新权限、授权附件，业务合同完全拒绝。UI 不渲染用户气泡，不调用普通 `onSendChat`。
- 原 direct API runtime 的 credentials 仅 per-request 存活（`model.ts:19–31`；`tasks/runtime.ts:307–308,733`）；不能假设 Host 永久拥有可恢复 Key，也不把它们存进 repair receipt。自动同 run 修复直接复用已授权 runtime closure。手动 repair 从既有账号/界面配置走现有授权 resolver，必须 pin 原 `task.runtimeBinding` 与私有 `s.runtimeHash===digest(runtime.runtimeFingerprint)`（现有 `service.ts:1106–1154`）。配置改变、Key 已轮换/撤销、原 provider/CLI/account 不可用 → 409/明确阻塞，不静默选择其他模型，不要求新 Key；runtimeHash 是单个修复提案的防重放边界，而非用户被永久绑定原模型。用户主动切换模型时，应显式重建请求/新提案并重新核对预算及权限，旧提案失效、不扩大 auth。首片仅可证实的纯 model/无工具 single-shot runtime，native Agent 若无明确隔离无工具能力 receipt 不准入，不能用一句「不要调用工具」冒充安全。
- 原 task 仍是 latest exact assistant reply、当前 `awaiting_answer`、原 user 在其前一条、owner/rootScope/turn/source/context/runtime/manifest 完全一致、未 active/archived/revoked、无待决 tool/业务 action。注意 `isExplicitSourceFreeReply` 要求 latest role=user（`presentation-coverage.ts:65–77`），原回复发布后不能直接对 current task 调用，也不能从模型投影剥离上下文制造授权。由 Host 从已认证存储定位原 user 之前的原 conversation prefix，保留全部原 metadata/context，核对 hash/实际授权，重用原 gate。原 turn 工具/外部读取/调查/缓存敏感资料迹象一律 veto。
- 在 kernel 同一个 atomic writer / root ledger / lifecycle fence 下，检查 expectedRevision/owner/access/receipt 状态后，原子 claim operationKey + repairGeneration、保留原 reply、记录 model admission reservation；新 runner 使用 `bindTaskExecution/admitModel` 或同等现有 checked/reserve 单次机制（`task-execution-context.ts:26–48`），不能调用普通 answer（后者会 turn++ 并清 reply：`task-kind-descriptors.ts:173–207`），不能重入普通 planner、技能加载、资料读取、工具 dispatch、外部业务动作或自动 memory write。
- 同 operationKey 重放返回已存在的 running/outcome+revision，不增模型调用；另一个 operationKey concurrent 同 proposal 已运行则 conflict。相同按钮重复点击网络断线，客户端用只读 status（或 GET proposal 返回本次状态）对账，不自动重投。若响应未收到但 admission 已写，你只知道 unknown/已预留成本；原生执行不能猜是否发出。进程重启发现 admitted/running 无确认回执，不自动再调用；标 interrupt/unknown，用户主动提供新明确授权时才可根据原预算发起新 operation。所有 failed patch 保留旧 reply/accepted 内容不变。
- 每步模型前后和提交前复核 session/runGeneration/sourceFingerprint/expected published digest/current task；revoke/暂停/新 turn/logout/任务版本变更可废弃迟到 patch。每次本次预算 ≤1 model，工具次数固定 0，费用/实际耗时入同 root run trace；不创建新 root 来绕过预算。无自动无限 repair，P0 自动最多 1 targeted patch 并占用现有 retry budget，手动一次明确同意最多一调用；失败呈现真实诊断与已保留内容。

## 5. 模型输出和提交协议

Patch mode 模型输入是原 authorized 用户请求、当前规范版本和可用的有限声明式 catalog、Host failure code/path（不要整包历史）、准确 rejected 原 indices、必要 approved context-free sibling descriptors/数据引用，明确这次只输出 strict JSON（或 provider 的已授权等价 JSON wire），不生成 prose、tool/action、权限或 artifact receipt：

```json
{"repairId":"<Host-issued digest/id>","replacements":[{"index":0,"block":{"kind":"composition","...":"..."}}]}
```

- 校验字段、exact set、无重复/越界/额外槽位、无 proposal 变更，受限字节深度；每一 replacement 用现有 `normalizeReplyDocumentDraft` + `validateReplyDocumentCandidate` + `ReplyDocumentBlocksSchema`。按现有 capability policy允许合法形式，不把领域模板写死，不强行沿用上个错误 kind 除非用户明确指定。
- 合并原始 slot 顺序再跑整体验收：`checkOrderedWire`、`replyDocumentSemanticIssues`、原任务 `verifyReplyDocumentScope`、`validateExplicitPresentation(originalRequest,merged)`，区分本地规则/语义/真实行为；如果重新选择呈现形式，依然要满足原任务功能而非仅过 schema。绝不跳过原验收或扩大权限。order 无法安全恢复时在原已验布局后追加补齐块，保留有效 refs；非法值引用不输出。
- **发布索引稳定性**：概念原 slot 用于 patch 验证；已经发布的 accepted array 保持完全同序、同 bytes（包括原先 canonical 的 id/属性）、同 publishedIndex 与 `deriveReplyBlockId(originalReplyId,publishedIndex)`。新增修复项按原 slot 排序 **追加** 到 published array 末尾，用 `documentOrder` 将逻辑原槽位映射至新的 publishedIndex（包括 value refs）；这样修早期缺失槽不会把现有交互状态错误绑定到新控件。零 accepted 直接按合法原 slots 构建；无原 order 则保留已发布正文和 accepted 顺序、按修复结果追加。重新验证全部公开 order 和 manifest，禁止改动 accepted digest。只替换 Host 失败提示为明确完整/仍缺失状态，不复活原始无效 prose。
- P0 在首次 publish 前合并，可以直接沿原 slots 构建 canonical document；P1 已发表后必须使用上述 stable publishedIndex 规则。
- 专用提交事务：同一 latest assistant id、同一原 turn，在已有 journal revision 内 commit 新的 DocumentDigest/repairRevision，记录上一已验 manifest/hash 和本次 operation result；只替换 task.reply 和 conversation 中 exact 当前 assistant 的表现部分，不 append 新 user turn、不生成重复 assistant id，不经普通 `publishConversationReply`（目前 duplicate id 防护）。已有 `committedReplyManifest` 仍用 task/turn/replyId + published index + digest 核对。现阶段不要随意改 `documentRevision=turn` 含义（旧本地交互状态依赖它）；新专用 `repairRevision` 和 task revision CAS/documentDigest 区分表现修订，已保留 block ID/digest 不变；新的 slot ID 确实新建。未来通用 malleable UI 多版本另行统一版本协议。
- 若部分替换合格、其他不合格，首片建议 transaction 全 patch 成功才 commit；失败仍显示原 partial 与明示失败码，避免同轮补丁悄悄引入未整体校验状态。已验 sibling 保留。以后依据原始槽位可支持单独提交确定通过的新增 slot，但仍需整体语义及引用检查。

## 6. 可落地顺序（先把“修复”做真）

| 切片 | 具体实现 | 独立验收 |
|---|---|---|
| P0-A 私有诊断和零有效情况 | 扩充 `reply-block-repair.ts` 的 receipt scope、纯诊断提取与 exact patch；复用 ordered-reply 减少重复遍历；不接 HTTP | 0/1/多 sibling、勇敢拒绝 invalid/unbounded wire、所有 rejected original slot 可见；program/textReview/业务动作 denied；证据参数、重复/越界/错序/旧 generation、accepted bytes/duplicate patch 不变。 |
| P0-B 同 run 定向修复 | executor 首次可定位的 L1 schema/局部语义拒绝捕获 checkpoint；在同授权 direct runner 中最多 1 patch model call，用原预算，正常 publish 前 reassemble；要是完整结构不可定位就 honest fail 或后续显式 regenerate_surface proposal | 真实 Host+合成同题第一轮坏 composition → 第二轮仅 replacements、modelCalls=2、toolCalls=0，不出现额外 planner/重复全文；原 prompt 内容/数据不丢；坏 patch 后真实 partial，不能假装三次 retry 都修复。 |
| P1-A 可公开 repairRef | 在实际 canonical partial/fallback 发布时封存 private proposal，public ref+code/slot summary 通过当前 authenticated task/GET 暴露；区分真实 0 个有效 vs 无可定位 slot | 同 owner exact latest reply 可读、跨 owner/turn/reply/lease/预算/重复账号、旧[0]无ref、Source-bearing 不可；不暴露 raw/Key；用户刷新能看到明确是否可修复及原运行时要求。 |
| P1-B 专用 repair action | kernel writer CAS+dedupe+runtime exact 检查 + bounded isolated direct reasoner；现有 API perms、预算、trace、cancel；专用 in-place commit 保留 accepted indices | 同点击重复/超时重连/旧 revision/切 scope/logout/原 reply 变更/预算耗尽/restart unknown 不追加模型/工具/消息；接受已发布 sibling local state，原文/manifest 版本可靠。 |
| P1-C 真正 UI | 使用 ref 读取 proposal，按钮显示可修复范围、原模型、失败码和消费预算；调用专用 action + exact authoritative task read 更新同一 messageId，不发自然语言新 turn；状态明确失败/完成/未知 | React+真实 Host fixture：已保留块状态（例如原 index1 被压缩为 published0，修原 index0 时不移动 published0）、草稿焦点不受影响；公开 indices 与 original slots 映射正确；0 组件时标题不说已生成；old/forged ref 无 action；真实 Web/Electron 逐步复验。 |
| P2 真实多模型对照 | 只在 P0/P1 安全验收完用已有授权原组合（DeepSeek 同原题，再陌生学科）测旧 55.7s 路径 vs patch | actual model calls、重试原因、原始断点、首可用/总耗时、正确交互/视觉、人类可用；不提高等级或暗切模型、不写死场景。 |

旧「补齐未通过组件」自然语言保留为明确的 **重新开始新对话请求** 用户选项，仅当用户主动选择新任务才触发；绝不贴 structured repair 标签。若当前失败源证据不足，按钮禁用、解释原因；不会继续发一句让模型猜。

本设计未修改 Host/前端功能，尚未运行任何额外模型、真实浏览器或全量测试。
