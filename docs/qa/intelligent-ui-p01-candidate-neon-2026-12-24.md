# P01 新候选 Antigravity Neon High：首轮回执与未完成状态

候选内容指纹 `5fbb364dff0eb1b7dc44508800422c0778ea6ea8e1565268063b18c70f139351`，Host PID66949（17:21:37启动）；Host未直接报告SHA，不能把启动时间当独立密码学证明。只读核对权威 SQLite，严格匹配首用户消息SHA256 `7846aba8da4f910fca6fc7cb6eba135d9a62e353a12691644dc08d25afb3111e`，payload hash有效。仅读取该虚构题安全回执，未读取模型原始候选、私有推理或其他用户任务；未自行发起调用。

- Task `ct_8e16dc953dfff595727dabcae54ef61b`，17:26:10.746创建，17:26:10.781启动，17:26:10.797首 dispatch。绑定 Antigravity · gemini-4-neon-high（requested，未获得独立 reported model 证据）。初检与约17:28检查均running，1模型0工具；启动 effort_applied/usage_update/phase各1，不能据此认为相比旧版改善。
- 最后一次定时核对17:31左右：首模型成功 provider receipt 17:30:08.504，耗时237.695秒，input 46237 / output 36931 tokens；首次可观察片段12.766秒，首次正文196.335秒，reply wire196.339秒（不含真实绘制）。旧版同题184.323秒超时无成功provider receipt/完整正文，因此新版延续等待确实取得首轮成功传输回执，但不等于生成合格UI。
- Host decision 17:30:08.555 `rejected / invalid_reply_document_blocks`, `blocks.0: program_ui_invalid_draft`；wire_parse 3.448ms、program_probe 2.331ms returned、document_candidate 0.825ms threw。returned 只是阶段函数返回，不代表验证通过。未读取原始草稿，不能猜错误具体字段。
- Host 17:30:08.599自动开始第二模型；累计2模型 /0工具、持久 activeMs 237815（运行中快照，不是最终计时）。最后观察 still running，无有效交互 UI/终态；不能宣称新的UI失败终态或修复通过。300s高档 lease是各ACP prompt，不是整个多attempt Host任务；由根协调器选择核对后续终态，禁止启动另一个同题请求或盲目重发。记录仅截至最后一次授权间隔检查。

## 17:32 terminal supplement (verified)

After user-authorized pause via real UI, exact journal now `paused` at 17:32:27.630 CST, hash verified. Second model `stopped` event elapsed139.031s, outcome `incomplete`; observation model_finished=false, first observed fragment/previously categorized thought timing13.981s, no second complete provider receipt or validation. Total active376.849s / 2 model calls / 0 tools. This is a confirmed Host pause, NOT proof of remote execution cancellation or provider billing outcome. No valid committed UI. User requested no further dispatch on this task.

Targeted fixed-rule extraction in first rejection verifies new field-level feedback is active: `source: provide one nonempty synchronous JavaScript function expression, at most 12KiB UTF-8`. This identifies the model wire source constraint (nonempty string and maximum UTF-8 bytes), not execution failure; exact subtype (missing/empty/non-string/too long) cannot be inferred and no source value was read. It is not a generic fallback or proof of an invalid drawing geometry. First provider response consumed 36,931 output tokens, with a late first visible text; that doesn't tell us the actual JS source length or private reasoning. New Host did reach validation but rejected the candidate safely. Actual UI result still fails acceptance, and the second model was stopped by user action.
