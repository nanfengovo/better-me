# Intelligent UI P01：旧 Host 实败与下一候选发布门禁（2026-12-24 17:12）

仅只读筛选同一虚构题的首条用户消息：SHA256 `7846aba8da4f910fca6fc7cb6eba135d9a62e353a12691644dc08d25afb3111e`，时间窗 16:51–17:12（CST）内有更新的 free_chat，SQLite 权威 payload hash 全部吻合。不给其他用户记录、原始模型候选、思考内容或密钥做投影。不曾发起新模型请求；此为旧运行进程数据，非发布候选结果。读 PID 5047：16:20:20 启动，仍在运行；没有对应源代码 SHA 启动回执，不能宣称加载当前工作树修复。

| 组合（仅可证绑定） | 任务 / 时间 CST | 模型调用 / 工具 | 判定 |
| --- | --- | ---: | --- |
| DeepSeek direct / requested deepseek-v4-pro（reported 未证实） | `ct_95ac9705d1dace74a9cee22f903b3746` 16:48:44→16:49:40；补齐及重试至16:51:49 | 首轮3/0，补齐累计10/0 | 首轮55.712s，partial 0 UI；补齐 `decision_repair_exhausted`。具体拒绝参见此前 P01 DeepSeek 复现回执。 |
| Antigravity / requested gemini-4-neon-high（reported 未证实） | `ct_d633a64dc9b02a544b07f1b00455dc81` 16:59:04→17:02:08 | 1/0 | `antigravity_acp_timeout` 184.323s；无成功模型回执/校验。 |
| OpenCode 槽A（requested/report model 未证实） | `ct_6ba9896a3c43c2e6be9a7e4522932ce5` 17:03:16→17:03:39；17:05:25→17:07:25 | 首轮3/0；补齐累计4/0 | 首轮23.502s，partial 0有效UI；补齐 timeout 120.120s。 |
| OpenCode 槽A，独立任务（requested/report model 未证实） | `ct_f4152ff6ac89400e8f486ccc74ff02b6` 17:08:30→17:09:05 | 3/0 | 34.853s，Host awaiting_answer、meta partial，0块，不能计完整成功。 |
| OpenCode 槽B（requested/report model 未证实） | `ct_57f5148ada6e629f7e51fdc09d2e3ae6` 17:09:49→17:11:49 | 1/0 | timeout 120.069s，未观察到首个回复片段或成功模型回执。 |
| Gemini API 直连 | 本时间窗同一 SHA 无独立匹配 | 无可核对数据 | 尚未证实，不能拿 Antigravity Neon 或改题结果替代。 |

## OpenCode 真实拒绝、耗时、身份缺口

| 任务 / 首轮 attempt | 模型耗时 | Host 安全拒绝 / 阶段 |
| --- | ---: | --- |
| 槽A #1 / 1 | 9.387s | `invalid_reply_document_blocks`, `blocks.0: program_ui_invalid_output`; program_probe returned 31.212ms；document_candidate threw 1.369ms。候选实际 rejected，最终领取等待30.362ms。 |
| 槽A #1 / 2 | 7.338s | `invalid_reply_document_blocks`, `blocks.0: program_ui_invalid_draft`; program_probe returned0.158ms、document_candidate threw0.056ms。 |
| 槽A #1 / 3 | 6.628s | partial；program_probe returned0.248ms，进度 degraded，未保留具体第三拒绝码。 |
| 槽A #2 / 1 | 11.398s | `invalid_reply_document_blocks`, `blocks.0: program_ui_invalid_draft`; program_probe returned0.547ms、document_candidate threw1.783ms。 |
| 槽A #2 / 2 | 14.395s | 同上，program_probe returned0.326ms、document_candidate threw0.088ms。 |
| 槽A #2 / 3 | 8.671s | partial；program_probe returned32.283ms、candidate disposition rejected、领取等待31.380ms；未保留具体第三拒绝码。 |

`program_probe returned` 只是函数结束，不代表通过。实际旧 Host 发生两类错误：输出的可执行结果无效（`program_ui_invalid_output`），以及程序草稿规范不合格（`program_ui_invalid_draft`）。`kernel/program-reply.ts:125–141` 对初稿明确限定字段（runtime/source/initialStateJson，状态须 JSON 字符串、非任意对象/Host receipt）；`capabilities/program-ui.ts:16,50` 产出对应安全码。不能从泛化错误反推是哪一个字段/用户所见具体现象，更不能放开验证。所有6次成功 provider 回执均记录 one-shot-isolated；首轮出现首个可观察回复片段约6.576–14.213s，接近模型完成，Host 校验仅毫秒，不是120秒失败根因。

超时两轮：execution observations 有 `model_finished:false`，recorderElapsedMs 120071 与120037，无 firstObservedFragmentMs；error generic `execution_error`，authoritative task.error=`timeout`。`native-tools/process.ts:237–273` spawn 受控子进程，默认120000ms wall timeout 后 SIGTERM，250ms 强杀兜底并等待 close；此符合回执特征，但历史回执不独立确认 signal 投递/远端终止、provider 实际启动或有无远端进展。不能认定为服务商 HTTP失败、授权失败或悬空模型已结束；不能盲重发。该两任务未发生任何 program 验证。

模型身份：`careerRuntimeBinding`（`packages/agent-contracts/src/career-task.ts:71–93`）只有显式 model/effort 时将其写入绑定；本案 OpenCode 绑定只有 id/label/location。`tasks/runtime.ts:487–503` 只将明确选择的模型 override 转发，否则用 native slot；`native-tools/adapters.ts:108–122` 使用有效 credential/model 生成实际 `--model betterme/...`，未读当前或历史凭据。`tasks/provider-observation.ts:10–15` 的完成 NativeDispatchReceipt 只保存 dispatch ID、mode、session observed，不保存 requested/reported model；独立回复 meta 仅 custom/opencode 槽标识。实际模型字段未证实，不能把账户槽名称（包括 QA 标签）当作真实模型身份，不能据此比较模型性能。

## 下一发布候选验收（全部未跑，失败禁止发布为已验证）

1. **候选锁定**：保留用户当前任务、现有工作树；发布前明确候选 SHA 或内容指纹、Web构建和Host启动时间/版本一致。旧 PID记录不能计入；实际运行中任务先安全对账，禁止中途重启。合成测试使用独立临时目录、无真实账户或网络，低内存串行。
2. **零模型合成回归**：L1声明式/ L1.5 program/ L2沙盒/降级/失败补齐/跨账户及过期回执/原始资料授权/模型无工具边界/停取消/迟到回执。合同及本地状态更新证明必须独立：真实几何拖动/播放/seek/toggle，样式与按钮自身变化不算证明；渲染可滚动、移动端/主题/语言不重置已确认状态。拒绝无效代码、错误 schema、禁止外部访问、未授权 memory/简历；失败如实不显示成功。
3. **真实模型对照，先P01、后留出题**：同一精确题哈希、干净会话、同一候选。先 OSAgent DeepSeek V4 Pro；已授权 Gemini API Neon（独立直连）；Antigravity Neon High；OpenCode 槽A、B（只有核对确切请求模型及实际 provider 观测后才作为可归因模型对照）。再已授权 Sol/其他模型、局部模型（资源充足时），任一授权/额度/本机条件阻塞单列，不以代用模型/模拟数据填绿格。实际 provider 模型回执缺失明确标 unknown，仍可报告该 Agent 连接通过/失败，但不可标确切模型组合通过。每个仅一次主动新请求，已知未知结果不得重发，候选有变须重跑受影响项。
4. **真实页面证据**：Host 完整有效 reply；不能只看到 `awaiting_answer`/HTTP200/partial；在真实 BetterMe 真实回答内验证操作、计算和动画实际产生预期变化、暂停/复位、多轮状态。不要求强制指定 L1.5/ L2 或固定模板；开放表达仍须有效、内容有实质、设计适配。另测至少两个未见领域（交互计算及复杂图形），确保非题目硬编码。截图标明真实live或隔离回放，后者不计真实模型成功。
5. **观测与恢复**：记录 exact task ID、Agent binding、requested/reported模型、effort（未知须标）、Host/模型开始/首片段/完整正文/校验阶段、重试原因、每次耗时、DOM提交、交互结果和0外部工具。timeout 与鉴权/配额/验证分开；退出码不作远端停止证明；补齐保留原授权与已过组件，不能隐式读取私有资料或重复业务操作。故障、partial、无可操作产物、不可归因模型或未核对远端结束均非完整通过。
6. **CI及范围**：相关定向、契约、负例、类型、lint和必须的全量构建/CI按同一候选验证。旧版本失败记录原样保留，修复后真测通过才解除相应门禁；资源或真实授权限制为明确 blocked/未验，不宣称全面通过。
