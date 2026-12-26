# Agent × 模型：真实运行的分段回执

## 读取已知、虚构、获得授权的 QA 任务

```sh
node scripts/qa-task-timing-receipt.mjs ct_<32位hex> --confirmed-fictional-task --watch-seconds 180
```

- 唯一精确 taskId。Mac 默认搜索 owner registry 的同名 task row，不枚举其它任务或资料；可用 `--task-dir` 指定隔离 QA 的 career-tasks-v1 数据目录。
- 只读 SQLite：匹配 owner/authority/payload SHA，读取匹配的 heartbeat（相同 payload_hash、generation、revision）。已有 authority 但 DB 不可用时不会偷偷读取旧镜像。无 authority 时旧 JSON 明确标成 legacy。
- 每 750ms 输出一行更新后的纯计量 JSON，任务停止或观察期限到即退出，不触发任务、回调、模型调用、重试或数据写入；观察期限到不等于任务已停止。
- 事件时间按当前 runGeneration；任务 usage 跨轮、跨恢复累计。不能把同一天所有轮的 activeMs 当单轮耗时。
- 不输 prompt、回答正文、private thought、工具参数/结果、provider id/账户/端点/路径。拒绝原因是固定 Host code 白名单或粗类目。未知字段不原样透传。

## 指标定义

|字段|含义|边界|
|---|---|---|
|createOrAnswerToStartedMs|最近创建/答复到本代 started 事件间隔|可能含人为等待或确认；不是实际模型排队|
|startedToFirstAdmissionMs|started 到首个 model 入场事件|包含 Host 支持/前置上下文/调度；不等于单一编排函数 CPU|
|hostReasonerElapsedMs|现有 traceModelReturn 计量|包括 adapter 提交与返回；非裸 LLM GPU 运算|
|providerReportedWallMs / providerReportedDurationMs|provider observation 记录|语义因 adapter 不同；不强制等同|
|localTiming|报告的 Ollama queued/load/prefill/decode (若存在)|字段缺失即未观测|
|fragmentTiming|适配器 recorder 真实非空首片、文本通道、已许可 provisional prose、ReplyDocument wire、thought 通道时间|起点是 recorder 创建，单调时钟；不是裸 provider socket TTFT、浏览器 paint 或完整私有思考链|
|returnToDecisionEventMs|对应收到回执到下一个 decision 事件间隔|含事务、校验、执行推进；不是仅验证 CPU；无对应 decision 或 receipt 时未测|
|retries|拒绝的原调用、原因码、下一调用、拒绝至下一次 admission 间隔|不会把每次模型调用都算重试；下一次实际返回耗时由 attempts 查阅|
|nonModelMsUnattributed|当前代 recorded span 减完整 reasoner elapsed 求和|未归因余量；运行中未拿到全部模型回执或负数时 null，不能命名为 Harness 时间|
|streamEvents|当前代最近 durable stream 的时间、已应用 effort、block 可用状态及模型结束|旧日志未存 delta，从原截图或历史日志无法反推首片或用户感知延迟|
|render|外部浏览器观测|缺失一律 null，不从 Host wall 反算|

## 下一层渲染/执行细化

真实 UI 测试者可在同一次前台/独立 QA 页面用统一 browser performance.now 基准采集：明确 Send→首个 provisional DOM 可见→已提交 DOM→实际控件可操作；点击/输入→状态变更→下一帧与 React Profiler commit actualDuration 分开。双 requestAnimationFrame 只表示浏览器具备绘制机会，不证明 OS 真正绘制，更不等于所有复杂图层完全绘制。隐藏标签页受节流影响，标识可见性，不能与活跃页面直接比较。实测屏幕图像是最终补充证据，不能单凭静态图证明可编辑/可播放。
上述浏览器采集暂未集成到产品，脚本可接受外部数值回执 `--render-receipt <file>`，仅接受 exact taskId/generation/revision，并且不导出原始浏览器日志/文本。此来源标 `operator_captured_browser_receipt`，不宣称自动可信。字段为 requestToFirstProvisionalMs、requestToFirstCommittedMs、requestToInteractiveMs、firstCommittedToInteractiveMs、interactionEventToFrameMs、reactCommitMs；未采集不要填 0。

纯校验 CPU 需要在实际调用处围绕解析/验证函数用 monotonic performance.now 计量，按 call+结果 receipt 写入只含 elapsed、validator enum、outcome、标准 reason 的结构化记录。不要在 `checkedAny` 或 `save` 整段计时假装验证，也不要用宽泛的 residual 当编排。多步骤应分别报告：wire parse/schema → 语义/覆盖 → 受控 program probe → commit/持久化 → client stream；校验失败才带关联 retry。预先冻结同题/候选/模型/强度，不在对照间变更条件而不标记。

## 验证

- `node --test scripts/qa-task-timing-receipt.test.mjs`：5/5，实际临时 SQLite、generation/call/retry、缺失回执、白名单/敏感哨兵、first callback 关联歧义拒绝。
- `node --import tsx --test apps/agent-host/tests/execution-journal.test.ts apps/agent-host/tests/task-ag-ui-stream.test.ts`：10/10，新字段旧 schema optional；成功与失败重试分别持久化，敏感文本不入库，token 量不再产生 35% 伪实测推理耗时。
- 修改范围 ESLint 通过。
- 真正历史公开虚构 J03-R1 task 第五代：模型 reasoner 19,278ms / provider wall 19,263ms，入场→回执 19,334ms，回执→决策事件 42ms，未归因余量 197ms；无历史首片/渲染数据，诚实标未知。未重跑模型、未重启正在使用 Host。

## 09:19 更新：精准校验阶段已接入执行器（非历史倒推）

- 每次已收到完整模型输出，收集实际执行的同步校验调用 elapsedMs（单调 wall，含可能的 GC/调度，不 await I/O；不是 CPU time）和真正 Program probe 异步 wall（含 sandbox setup/wait，不与同步总和混称 CPU）。解析、源序列绑定、文本补丁锚定、部件检查、文档候选、文档顺序、最终 schema、意图判定、交付核验、授权 scope、明确场景语义分开记录；`document_candidate` 本身是组合校验，未细分内部每项。
- stage outcome 为 returned/threw，只说明调用执行结果；最终 validationOutcome 是 accepted/rejected/partial，和原 trace.outcome 分离（旧重试/计划逻辑不变）。例如程序内部返回被拒绝块时仍记录 probe returned，而最终可能 partial/rejected。
- 记录保存在现有模型回执之后的对应 decision（绑定 generation/call/attempt/parentSequence，不另建 resultOf）；已有同事务 decision 优先附加，无 decision 的计划/草稿继续路径新增中性的纯观察 decision。断权或缺失回执不重新写历史，业务/数据发布权限不变。
- 精确 late callback / CPU profiling / 浏览器实际绘制仍未覆盖；浏览器手工数值回执独立。如果旧日志没有 validationStages 字段，只显示事件间隔上界与未测，不生成假数据。
- 验证：真实隔离 Kernel scripted mock malformed→valid，2 model /0 tool、拒绝+成功各绑定对应模型回执，重启读回完全一致；既有 free-chat/HTTP/stream 共74/74；QA exporter 6/6；定向 ESLint/diff-check通过。另只改变新 source-free cloud route program seal 使用原始 owner-bound task metadata；旧 legacy/local 语义保持；对应 cloud/source exclusion 10/10。未重启、未部署，真实模型复验由主测试次序执行。

## N01：实际反重力 Neon High（旧候选，首片/精确校验未计量）

2026-12-24 09:10–09:15（UTC+8）。`ct_79c6cd4bba05d6a11e169c28687c0b82` 权威 SQLite 119条定向观测；awaiting_answer rev8，2 model/0 tool，无 rejection 或 retry。High effort 两次 applied 回执。279,808ms active，Host reasoner 279,477ms，未归因余量331ms。

|调用|Host reasoner|provider wall|provider tokens input/output|回执后|
|---|---:|---:|---:|---|
|1：意图 plan|109,722ms|109,691ms|32,166/14,787|84ms 至下一 admission，无独立 decision；非纯校验时间|
|2：生成|169,755ms|169,714ms|54,584/24,410|128ms 至最终 decision，非纯校验时间|

来源：`output/verification/real-model-ui-2026-12-24/neon-ab/N01-acp-live-timing.jsonl`。provider token 计数由实际返回回执上报，不认定全部 token 可见。仅测到 Host 状态和回执，UI质量/交互/真实 screenshot 由主测试独立验收；原候选未部署首片元数据和新 validation stage，历史不反填。约99.88%为 measured reasoner interval，包含 adapter/SDK/CLI 等，不能据此断言裸 LLM GPU 计算占比。
